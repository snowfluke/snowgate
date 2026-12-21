// snowgate speak "<text>": one clip, for scripts and coding agents. It never
// asks anything. Progress goes to stderr and only the file's path to stdout.
import fs from "node:fs";
import path from "node:path";
import type { Speech } from "../aistudio/speech.ts";
import { NotRunningError, parseDialog, savedLine, SpeakError, SPEECH_PAGE, suggestFile } from "./speechClient.ts";
import { findOrStartReceiver, type Receiver } from "./speechReceiver.ts";

export type SpeakArgs = { kind: "speak"; text: string; out: string | undefined; voice: string | undefined; style: string | undefined } | { kind: "speak_dialog"; script: string; out: string | undefined };

function readDialog(script: string): string {
  try {
    return fs.readFileSync(script, "utf8");
  } catch (err) {
    throw new SpeakError(`Snowgate cannot read the dialog ${script}: ${(err as Error).message}`);
  }
}

export async function runSpeak(args: SpeakArgs): Promise<number> {
  let receiver: Receiver | undefined;
  try {
    const speech: Speech = args.kind === "speak" ? { text: args.text, voice: args.voice, style: args.style } : { lines: parseDialog(readDialog(args.script)) };
    const out = args.out ?? suggestFile(args.kind === "speak" ? args.text : path.parse(args.script).name, process.cwd());
    receiver = await findOrStartReceiver(process.cwd(), () => {});
    const { client, kind } = receiver;
    if ("lines" in speech && !(await client.status()).dialogs) throw new SpeakError("The receiver that runs is too old for dialogs. Stop it, then start it again.");
    const { id, file } = await client.submit({ ...speech, out: path.resolve(out), autoRun: false });
    console.error(`${path.basename(file)} waits for a click on Run in AI Studio.`);
    // A page needs up to 2 s to find a receiver that has just started, so only an older one can tell.
    if (kind === "own") {
      console.error(`No receiver runs, so this command is the receiver until the clip is saved. If it ends early, the clip is lost.
The person must have ${SPEECH_PAGE} open and visible in the browser with the Snowgate extension. If the extension asks for a key, "snowgate receiver" shows it.`);
    } else if (!(await client.status()).pageOpen) {
      console.error(`The speech page is not open or not visible. The person must open ${SPEECH_PAGE} in the browser with the Snowgate extension.`);
    }

    // Only Ctrl+C cancels. When a coding agent's time limit ends this process
    // another way, a clip in another terminal's receiver keeps waiting and is still saved after Run.
    let cancelled = false;
    process.once("SIGINT", () => {
      cancelled = true;
    });
    const state = await client.wait(id, () => cancelled);
    if (state.kind === "failed") throw new SpeakError(state.error);
    if (state.kind === "cancelled") {
      console.error("Cancelled.");
      return 130;
    }
    console.error("lines" in speech ? `Saved a dialog of ${speech.lines.length} lines, ${state.seconds.toFixed(1)} s. Voices: ${state.voice}.` : savedLine(state));
    console.log(state.file);
    return 0;
  } catch (err) {
    if (!(err instanceof SpeakError)) throw err;
    console.error(err instanceof NotRunningError ? "The receiver stopped before the clip was saved. Ask for the clip again." : err.message);
    return 1;
  } finally {
    receiver?.stop();
  }
}
