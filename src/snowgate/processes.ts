// Background processes: dev servers, watchers and long jobs that outlive one
// tool call. They belong to the Snowgate process, so they survive Gemini's
// new MCP session each turn, and they stop when Snowgate stops.
//
// State machine (see the design doc, "Background processes"):
//   (none)  → running  start(), with fewer than 5 running (the guard ran before, in decide())
//   running → exited   the process ends by itself
//   running → stopped  stop()
//   running → killed   stopAll(), when Snowgate shuts down
// exited, stopped and killed are terminal; the entry stays so its output can be read.
import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { bashArgs, killTree } from "./shell.ts";

export const MAX_RUNNING = 5;
export const PROCESS_BUFFER_CHARS = 200_000;
export const READ_MAX_CHARS = 30_000;
const NAME_MAX = 40;
const STOP_WAIT_MS = 2000;

export type ProcessStatus = "running" | "exited" | "stopped" | "killed";
export type ProcessInfo = { id: string; name: string; command: string; status: ProcessStatus; exitCode: number | null; startedAt: string };

type Entry = {
  info: ProcessInfo;
  child: ChildProcess;
  exited: Promise<void>;
  text: string; // the newest output, at most PROCESS_BUFFER_CHARS
  base: number; // the offset of text[0] in everything the process printed
};

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export class ProcessManager {
  readonly #bash: string;
  readonly #folder: string;
  readonly #now: () => number;
  readonly #entries = new Map<string, Entry>();
  #nextId = 1;

  constructor(opts: { bash: string; folder: string; now: () => number }) {
    this.#bash = opts.bash;
    this.#folder = opts.folder;
    this.#now = opts.now;
  }

  start(command: string, name: string | undefined, env: NodeJS.ProcessEnv): { kind: "started"; info: ProcessInfo } | { kind: "limit" } {
    if (this.list().filter((p) => p.status === "running").length >= MAX_RUNNING) return { kind: "limit" };
    const child = spawn(this.#bash, bashArgs(command), {
      cwd: this.#folder,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32", // its own process group, so stop() reaches its children
      windowsHide: true,
    });
    const id = `p${this.#nextId++}`;
    const info: ProcessInfo = {
      id,
      name: name ?? (command.length > NAME_MAX ? `${command.slice(0, NAME_MAX)}…` : command),
      command,
      status: "running",
      exitCode: null,
      startedAt: new Date(this.#now()).toISOString(),
    };
    const entry: Entry = {
      info,
      child,
      text: "",
      base: 0,
      exited: new Promise((resolve) => {
        child.once("exit", (code) => {
          if (info.status === "running") info.status = "exited";
          info.exitCode = code;
          resolve();
        });
        child.once("error", (err) => {
          this.#append(entry, `\n[could not start: ${err.message}]\n`);
          if (info.status === "running") info.status = "exited";
          resolve();
        });
      }),
    };
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder("utf8");
      stream?.on("data", (data: Buffer) => this.#append(entry, decoder.write(data)));
    }
    this.#entries.set(id, entry);
    return { kind: "started", info };
  }

  #append(entry: Entry, chunk: string): void {
    entry.text += chunk;
    let drop = entry.text.length - PROCESS_BUFFER_CHARS;
    if (drop <= 0) return;
    if (isLowSurrogate(entry.text.charCodeAt(drop))) drop++;
    entry.text = entry.text.slice(drop);
    entry.base += drop;
  }

  // Output after offset since (default: the start of what is kept). A read
  // returns at most READ_MAX_CHARS, the newest part; skipped says how much it left out.
  read(id: string, since: number | undefined): { info: ProcessInfo; output: string; next: number; skipped: number } | undefined {
    const entry = this.#entries.get(id);
    if (!entry) return undefined;
    const end = entry.base + entry.text.length;
    let from = Math.max(since ?? entry.base, entry.base);
    from = Math.min(from, end);
    let skipped = Math.max(from - (since ?? from), 0); // fell out of the buffer before this read
    if (end - from > READ_MAX_CHARS) {
      skipped += end - from - READ_MAX_CHARS;
      from = end - READ_MAX_CHARS;
      if (isLowSurrogate(entry.text.charCodeAt(from - entry.base))) from++;
    }
    return { info: { ...entry.info }, output: entry.text.slice(from - entry.base), next: end, skipped };
  }

  async stop(id: string): Promise<ProcessInfo | undefined> {
    const entry = this.#entries.get(id);
    if (!entry) return undefined;
    if (entry.info.status === "running") await this.#kill(entry, "stopped");
    return { ...entry.info };
  }

  list(): ProcessInfo[] {
    return [...this.#entries.values()].map((e) => ({ ...e.info }));
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#entries.values()].filter((e) => e.info.status === "running").map((e) => this.#kill(e, "killed")));
  }

  async #kill(entry: Entry, status: "stopped" | "killed"): Promise<void> {
    entry.info.status = status;
    if (entry.child.pid !== undefined) killTree(entry.child.pid);
    await Promise.race([entry.exited, new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS))]);
    // A grandchild that escaped the kill (on Windows, taskkill cannot always
    // follow Git Bash's children) can hold the pipes open and keep Snowgate
    // from exiting. Let go of them. ponytail: the orphan itself keeps running;
    // a Windows job object would stop it, which Node does not offer.
    entry.child.stdout?.destroy();
    entry.child.stderr?.destroy();
    entry.child.unref();
  }
}
