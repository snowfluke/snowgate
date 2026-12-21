// Speech jobs: `snowgate speak` hands in a text, the browser extension fills
// it into AI Studio's speech page, the person clicks Run, and the extension
// brings the audio back to be saved in the shared folder.
//
// State machine of one job:
//   (new)   → waiting    submit   the harness; the output file is inside the folder, ends in .wav and is free
//   waiting → saving     deliver  the extension; the audio is a complete WAV file
//   waiting → failed     fail     the extension: AI Studio could not make it, or the person skipped it
//   waiting → cancelled  cancel   the harness, with Ctrl+C
//   saving  → done       saved    the server wrote the file
//   saving  → failed     fail     the server could not write it
// done, failed and cancelled are final. Any other step is refused. saving
// exists so that two tabs cannot deliver one job twice.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isInside, resolveInFolder } from "../snowgate/paths.ts";

// autoRun: the person said yes to this clip, so the extension clicks Run. A
// clip that they typed in the terminal starts with it. An agent's clip gets it
// only from the person's click on "Run all" (allowRun), or an agent could use
// up their quota alone.
export type SpeechLine = { text: string; voice: string; style?: string | undefined };
// What to say: one text, or the lines of a dialog. AI Studio makes a dialog in
// one request, as one file, with at most two voices.
export type Speech = { text: string; voice?: string | undefined; style?: string | undefined } | { lines: SpeechLine[] };
export type SpeechRequest = Speech & { out: string; autoRun: boolean };
export type SpeechState =
  | { kind: "waiting" }
  | { kind: "saving" }
  // voice and style are what AI Studio's page showed, not only what was asked.
  | { kind: "done"; file: string; seconds: number; voice: string; style: string }
  | { kind: "failed"; error: string }
  | { kind: "cancelled" };
export type SpeechJob = Speech & { id: string; file: string; autoRun: boolean };
export const MAX_DIALOG_VOICES = 2;
export type Delivery = { wav: Buffer; voice: string; style: string };

// A request the caller must change, such as a file that exists already.
export class SpeechRequestError extends Error {}
// A step the state machine does not have, such as audio for a cancelled job.
export class SpeechStateError extends Error {}

type Event = "deliver" | "fail" | "cancel" | "saved";
const TRANSITIONS: Record<string, SpeechState["kind"]> = {
  "waiting:deliver": "saving",
  "waiting:fail": "failed",
  "waiting:cancel": "cancelled",
  "saving:saved": "done",
  "saving:fail": "failed",
};

const WAV_HEADER = 44;
// While AI Studio still streams, its player holds a valid WAV of under 0.1 s.
// The extension waits for the full one; this refuses a stub that gets through.
const MIN_SECONDS = 0.2;

export function wavSeconds(wav: Buffer): number {
  const isWav = wav.length > WAV_HEADER && wav.toString("latin1", 0, 4) === "RIFF" && wav.toString("latin1", 8, 12) === "WAVE" && wav.toString("latin1", 36, 40) === "data";
  if (!isWav) throw new SpeechRequestError("AI Studio's audio is not a WAV file that Snowgate knows.");
  // Not the header's own bytes per second at 28: AI Studio writes twice the real number there.
  const bytesPerSecond = (wav.readUInt32LE(24) * wav.readUInt16LE(22) * wav.readUInt16LE(34)) / 8;
  const dataSize = wav.readUInt32LE(40);
  if (bytesPerSecond === 0 || dataSize !== wav.length - WAV_HEADER) throw new SpeechRequestError("AI Studio's audio is not complete.");
  const seconds = dataSize / bytesPerSecond;
  if (seconds < MIN_SECONDS) throw new SpeechRequestError("AI Studio's audio is only a short piece of the clip.");
  return seconds;
}

export class SpeechJobs {
  readonly #folder: string;
  readonly #jobs = new Map<string, { job: SpeechJob; state: SpeechState }>();

  constructor(folder: string) {
    this.#folder = folder;
  }

  // The file is checked here and not only when saving, so nobody makes a clip that cannot be saved.
  async submit(request: SpeechRequest): Promise<SpeechJob> {
    const file = await this.#outputFile(request.out);
    if (fs.existsSync(file)) throw new SpeechRequestError(`${file} exists already. Give another file name.`);
    for (const { job, state } of this.#jobs.values()) {
      if (job.file === file && (state.kind === "waiting" || state.kind === "saving")) throw new SpeechRequestError(`Another clip is already waiting to be saved as ${file}. Give another file name.`);
    }
    const { out: _out, ...speech } = request;
    const job: SpeechJob = { ...speech, id: crypto.randomUUID(), file };
    this.#jobs.set(job.id, { job, state: { kind: "waiting" } });
    return job;
  }

  // An extension from before dialogs would fill in a wrong text.
  failDialogs(error: string): void {
    for (const { job, state } of this.#jobs.values()) if ("lines" in job && state.kind === "waiting") this.fail(job.id, error);
  }

  // The oldest job that waits; a Map keeps the order of submit.
  next(): SpeechJob | undefined {
    for (const { job, state } of this.#jobs.values()) if (state.kind === "waiting") return job;
    return undefined;
  }

  waitingIds(): string[] {
    return [...this.#jobs.values()].filter(({ state }) => state.kind === "waiting").map(({ job }) => job.id);
  }

  // Only the named clips: one that an agent adds later needs a new click.
  // A clip that is final by now is left alone.
  allowRun(ids: string[]): void {
    for (const id of ids) {
      const entry = this.#jobs.get(id);
      if (entry?.state.kind === "waiting") entry.job.autoRun = true;
    }
  }

  state(id: string): SpeechState | undefined {
    return this.#jobs.get(id)?.state;
  }

  fileOf(id: string): string {
    return this.#jobs.get(id)?.job.file ?? id;
  }

  async deliver(id: string, delivery: Delivery): Promise<SpeechState> {
    const seconds = wavSeconds(delivery.wav);
    const { job } = this.#move(id, "deliver", { kind: "saving" });
    try {
      // Checked again: the folder can have changed while the job waited.
      const file = await this.#outputFile(job.file);
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, delivery.wav, { flag: "wx" });
      return this.#move(id, "saved", { kind: "done", file, seconds, voice: delivery.voice, style: delivery.style }).state;
    } catch (err) {
      const why = (err as NodeJS.ErrnoException).code === "EEXIST" ? `${job.file} was made by something else in the meantime` : (err as Error).message;
      return this.#move(id, "fail", { kind: "failed", error: `Snowgate could not save the clip: ${why}. The clip is still in AI Studio, under Download.` }).state;
    }
  }

  fail(id: string, error: string): SpeechState {
    // Only a waiting job: a second tab must not fail a clip that is being saved.
    if (this.state(id)?.kind === "saving") throw new SpeechStateError("This clip is being saved.");
    return this.#move(id, "fail", { kind: "failed", error }).state;
  }

  cancel(id: string): SpeechState {
    return this.#move(id, "cancel", { kind: "cancelled" }).state;
  }

  #move(id: string, event: Event, to: SpeechState): { job: SpeechJob; state: SpeechState } {
    const entry = this.#jobs.get(id);
    if (!entry) throw new SpeechStateError("Snowgate does not know this clip. It was perhaps restarted.");
    if (TRANSITIONS[`${entry.state.kind}:${event}`] !== to.kind) throw new SpeechStateError(`This clip is ${entry.state.kind} already.`);
    entry.state = to;
    return entry;
  }

  async #outputFile(requested: string): Promise<string> {
    if (path.extname(requested).toLowerCase() !== ".wav") throw new SpeechRequestError("The output file must end in .wav.");
    const file = await resolveInFolder(this.#folder, requested);
    const git = path.join(fs.realpathSync.native(this.#folder), ".git");
    if (isInside(git, file)) throw new SpeechRequestError("The output file cannot be inside .git.");
    return file;
  }
}
