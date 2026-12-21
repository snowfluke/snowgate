// snowgate speak without a text: asks for one clip after another. It starts
// the speech endpoint itself when none runs, so one terminal is enough, and
// coding agents in the same folder can hand in clips while it is open.
import fs from "node:fs";
import type { Server } from "node:http";
import path from "node:path";
import readline from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { createSpeechApp } from "../aistudio/app.ts";
import { AISTUDIO_KEY_PATH, loadOrCreateKey } from "../aistudio/key.ts";
import { AISTUDIO_PORT } from "./args.ts";
import { NotRunningError, savedLine, SpeakError, SPEECH_PAGE, SpeechClient, suggestFile } from "./speechClient.ts";
import { important } from "./style.ts";

// Google's featured voices (ai.google.dev/gemini-api/docs/speech-generation,
// 2026-12-21). Only for Tab and "?": AI Studio decides which names exist.
const VOICES: Record<string, string> = {
  Achernar: "soft", Achird: "friendly", Algenib: "gravelly", Algieba: "smooth", Alnilam: "firm", Aoede: "breezy",
  Autonoe: "bright", Callirrhoe: "easy-going", Charon: "informative", Despina: "smooth", Enceladus: "breathy", Erinome: "clear",
  Fenrir: "excitable", Gacrux: "mature", Iapetus: "clear", Kore: "firm", Laomedeia: "upbeat", Leda: "youthful",
  Orus: "firm", Puck: "upbeat", Pulcherrima: "forward", Rasalgethi: "informative", Sadachbia: "lively", Sadaltager: "knowledgeable",
  Schedar: "even", Sulafat: "warm", Umbriel: "easy-going", Vindemiatrix: "gentle", Zephyr: "bright", Zubenelgenubi: "casual",
};
const VOICE_WIDTH = 28;
const MAX_VOICE_COLUMNS = 3;
const NO_STYLE = "-";
// A pasted text arrives as many lines at once; a person needs longer between two.
const PASTE_GAP_MS = 40;
const PAGE_WAIT_MS = 5000;

type Streams = { input: NodeJS.ReadableStream; output: NodeJS.WritableStream & { isTTY?: boolean; columns?: number } };

// One question at a time, with lines from elsewhere printed above it.
class Terminal {
  readonly #rl: readline.Interface;
  readonly #output: Streams["output"];
  #pending: ((answer: string | undefined) => void) | undefined;
  #lines: string[] = [];
  #timer: NodeJS.Timeout | undefined;
  #completeVoices = false;
  #closed = false;
  // What Ctrl+C does while no question is open.
  onInterrupt: () => void = () => {};

  constructor({ input, output }: Streams) {
    this.#output = output;
    this.#rl = readline.createInterface({
      input,
      output,
      terminal: output.isTTY === true,
      completer: (typed: string) => [this.#completeVoices ? Object.keys(VOICES).filter((v) => v.toLowerCase().startsWith(typed.toLowerCase())) : [], typed],
    });
    this.#rl.on("line", (line) => {
      if (!this.#pending) return;
      this.#lines.push(line);
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.#answer(this.#lines.join("\n")), PASTE_GAP_MS);
    });
    const interrupt = () => (this.#pending ? this.#answer(undefined) : this.onInterrupt());
    this.#rl.on("SIGINT", interrupt);
    this.#rl.on("close", () => {
      this.#closed = true;
      interrupt();
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  // undefined: Ctrl+C, or the input ended.
  ask(question: string, opts: { voices?: boolean } = {}): Promise<string | undefined> {
    if (this.#closed) return Promise.resolve(undefined);
    this.#completeVoices = opts.voices === true;
    this.#lines = [];
    return new Promise((resolve) => {
      this.#pending = resolve;
      this.#rl.setPrompt(question);
      this.#rl.prompt();
    });
  }

  print(text: string): void {
    if (!this.#pending) {
      this.#output.write(`${text}\n`);
      return;
    }
    if (this.#output.isTTY) this.#output.write("\r\x1b[K");
    this.#output.write(`${text}\n`);
    this.#rl.prompt(true);
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#rl.close();
  }

  #answer(value: string | undefined): void {
    const resolve = this.#pending;
    this.#pending = undefined;
    clearTimeout(this.#timer);
    if (value === undefined) this.#output.write("\n");
    resolve?.(value?.trim());
  }
}

export function voiceTable(terminalWidth: number): string {
  const columns = Math.min(MAX_VOICE_COLUMNS, Math.max(1, Math.floor((terminalWidth - 2) / VOICE_WIDTH)));
  const cells = Object.entries(VOICES).map(([name, sound]) => `${name} (${sound})`.padEnd(VOICE_WIDTH));
  const rows: string[] = [];
  for (let i = 0; i < cells.length; i += columns) rows.push(`  ${cells.slice(i, i + columns).join("").trimEnd()}`);
  return `${rows.join("\n")}\n  Other AI Studio voices work too.`;
}

function listen(folder: string, key: string, log: (line: string) => void): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createSpeechApp({ folder, key, port: AISTUDIO_PORT, log }).listen(AISTUDIO_PORT, "127.0.0.1", () => resolve(server));
    server.once("error", (err: NodeJS.ErrnoException) =>
      reject(err.code === "EADDRINUSE" ? new SpeakError(`Port ${AISTUDIO_PORT} is in use by another program. Stop it, then start again.`) : err),
    );
  });
}

export async function runSpeakSession(
  defaults: { voice: string | undefined; style: string | undefined },
  streams: Streams = { input: process.stdin, output: process.stdout },
  cwd: string = process.cwd(),
): Promise<number> {
  const terminal = new Terminal(streams);
  let server: Server | undefined;
  // This session tells about its own clip itself; the endpoint's lines are for the agents' clips.
  // Compared by name: the endpoint's paths are real paths, this one can go through a symlink.
  let ownName: string | undefined;
  const log = (line: string) => {
    if (ownName === undefined || !line.includes(ownName)) terminal.print(`  ${line}`);
  };
  try {
    const key = loadOrCreateKey(AISTUDIO_KEY_PATH);
    const client = new SpeechClient(key);
    let folder: string;
    try {
      folder = (await client.status()).folder;
    } catch (err) {
      if (!(err instanceof NotRunningError)) throw err;
      folder = fs.realpathSync.native(cwd);
      server = await listen(folder, key, log);
    }
    terminal.print(`Speech clips are saved in ${folder}\nPress Enter to accept a [suggestion], and Ctrl+C to stop.\n`);
    await waitForPage(client, terminal, key);

    let { voice, style } = defaults;
    let lastText: string | undefined;
    for (;;) {
      const typed = await terminal.ask(lastText === undefined ? "Text: " : "\nText [the same again]: ");
      if (typed === undefined) return 0;
      const text = typed || lastText;
      if (text === undefined) continue;

      let pickedVoice = await terminal.ask(`Voice [${voice ?? "as in AI Studio"}] (Tab completes, ? lists): `, { voices: true });
      while (pickedVoice === "?") {
        terminal.print(voiceTable(streams.output.columns ?? 80));
        pickedVoice = await terminal.ask(`Voice [${voice ?? "as in AI Studio"}]: `, { voices: true });
      }
      if (pickedVoice === undefined) return 0;
      const pickedStyle = await terminal.ask(style === undefined ? 'Style [none], such as "warm and calm": ' : `Style [${style}] (${NO_STYLE} for none): `);
      if (pickedStyle === undefined) return 0;
      const suggestion = suggestFile(text, cwd);
      const pickedFile = await terminal.ask(`File [${suggestion}]: `);
      if (pickedFile === undefined) return 0;

      lastText = text;
      voice = pickedVoice || voice;
      style = pickedStyle === NO_STYLE ? undefined : pickedStyle || style;
      const out = path.resolve(cwd, pickedFile === "" ? suggestion : path.extname(pickedFile) ? pickedFile : `${pickedFile}.wav`);
      try {
        ownName = path.basename(out);
        const made = await client.submit({ text, voice, style, out, autoRun: true });
        terminal.print(`\nMaking ${path.basename(made.file)}. Keep the AI Studio page visible; if it asks for something, do it there. Ctrl+C cancels this clip.`);
        let cancelled = false;
        terminal.onInterrupt = () => {
          cancelled = true;
        };
        const state = await client.wait(made.id, () => cancelled);
        if (state.kind === "done") terminal.print(`${savedLine(state)}\n${state.file}`);
        else terminal.print(state.kind === "failed" ? state.error : "Cancelled.");
      } catch (err) {
        // A wrong name or a taken file: say it and ask again, with the text kept.
        if (!(err instanceof SpeakError) || err instanceof NotRunningError) throw err;
        terminal.print(err.message);
      } finally {
        ownName = undefined;
        terminal.onInterrupt = () => {};
      }
      if (terminal.closed) return 0;
    }
  } catch (err) {
    if (!(err instanceof SpeakError)) throw err;
    terminal.print(err.message);
    return 1;
  } finally {
    terminal.close();
    server?.closeAllConnections();
    server?.close();
  }
}

// An open page asks for clips every 2 s. The key is shown only when nothing does.
async function waitForPage(client: SpeechClient, terminal: Terminal, key: string): Promise<void> {
  for (const end = Date.now() + PAGE_WAIT_MS; Date.now() < end && !terminal.closed; await sleep(250)) {
    if ((await client.status()).pageOpen) {
      terminal.print("AI Studio's speech page is connected.\n");
      return;
    }
  }
  terminal.print(`AI Studio's speech page is not connected yet. You can already type; the clip waits for the page.
  1. Open ${SPEECH_PAGE} in the browser with the Snowgate extension, and keep the tab visible.
  2. If the extension asks for a key, paste this one:
     ${important(key, "tempel kunci ini di ekstensi Snowgate")}
`);
}
