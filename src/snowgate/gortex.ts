// Gortex (https://gortex.dev, Apache-2.0) keeps a code graph of a repository
// and answers "who calls this?" without reading files. When the gortex
// command is installed, Snowgate registers the shared folder with Gortex
// (`gortex track`, kept in ~/.gortex), connects to its MCP server inside the
// folder, and offers Gemini a few read-only queries as gortex_<name> tools.
//
// Measured with Gortex 0.64.13 on 2026-12-10: a query answers only for the
// repository its working directory is in, and a query into another tracked
// repository is refused. A shared subfolder does not see its parent's files,
// symlinks are not indexed, and an edit shows in answers within 4 s. Snowgate still passes Gemini's arguments through a
// fixed list per tool, so arguments such as repo, workspace or allow_secrets
// never reach Gortex.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { GortexUsers } from "./gortexUsers.ts";

const run = promisify(execFile);

// The program to run; tests give a stand-in with the same commands.
export type GortexCommand = { file: string; args: string[] };
export const GORTEX: GortexCommand = { file: "gortex", args: [] };

// Gortex's own tool names. tools/gortex.ts defines what Gemini sees.
export const GORTEX_TOOL_NAMES = [
  "search_symbols",
  "find_usages",
  "get_callers",
  "get_call_chain",
  "get_dependencies",
  "get_dependents",
  "get_symbol_source",
  "find_implementations",
] as const;
export type GortexToolName = (typeof GORTEX_TOOL_NAMES)[number];

// A large repository can take minutes to index the first time.
const TRACK_TIMEOUT = "10m";
// A daemon that just started refuses track for a few seconds and says
// "retry shortly" (measured: --loading-wait does not cover this).
const TRACK_RETRIES = 30;
const TRACK_RETRY_MS = 2_000;
const CONNECT_TIMEOUT_MS = 30_000;
// Under Gemini's ~60 s per call, like run_command's 45 s.
const CALL_TIMEOUT_MS = 40_000;
// Gortex cuts its own answer at this size, which keeps Gemini's turn small.
const ANSWER_MAX_BYTES = 20_000;

export type GortexState =
  | { kind: "starting" }
  | { kind: "ready"; client: Client; options: Map<GortexToolName, Set<string>> }
  | { kind: "off"; reason: string };

export class Gortex {
  readonly #command: GortexCommand;
  readonly #folder: string;
  #state: GortexState = { kind: "starting" };
  // The other Snowgates on this computer that use the daemon, which decides
  // whether this one may stop it.
  readonly #users: GortexUsers;
  // A daemon start in progress: stop() waits for it, so a stop during start
  // still stops the daemon that start was launching.
  #launching: Promise<void> | undefined;

  // usersDir: where the Snowgates that use the daemon list themselves (gortexUsers.ts).
  constructor(command: GortexCommand, folder: string, usersDir: string) {
    this.#command = command;
    this.#folder = folder;
    this.#users = new GortexUsers(usersDir);
  }

  get state(): GortexState {
    return this.#state;
  }

  // Never rejects: Snowgate works without Gortex, so a failure only turns it off.
  async start(): Promise<GortexState> {
    let daemonRunning: boolean;
    try {
      // Listed before the check, so a Snowgate that stops meanwhile leaves the daemon to this one.
      this.#users.join();
      daemonRunning = await this.#succeeds(["daemon", "status"]);
    } catch (err) {
      const notInstalled = (err as NodeJS.ErrnoException).code === "ENOENT";
      if (this.#state.kind === "starting") this.#state = { kind: "off", reason: notInstalled ? "not installed" : firstLine((err as Error).message) };
      return this.#state;
    }
    try {
      // Snowgate stopped while Gortex was checking: start nothing more.
      if (this.#state.kind !== "starting") return this.#state;
      // track --wait needs a running daemon.
      if (!daemonRunning) {
        this.#launching = run(this.#command.file, [...this.#command.args, "daemon", "start", "--detach"]).then(() => {
          this.#users.markStarted();
        });
        await this.#launching;
        if (this.#state.kind !== "starting") return this.#state;
      }
      await this.#track();
      const transport = new StdioClientTransport({
        command: this.#command.file,
        args: [...this.#command.args, "mcp", "--tools", "nav", "--no-progress", "--log-level", "error"],
        cwd: this.#folder,
        env: stringEnv(process.env),
        stderr: "ignore",
      });
      const client = new Client({ name: "snowgate", version: "1" });
      await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, "Gortex did not start within 30 s");
      const listed = (await withTimeout(client.listTools(), CONNECT_TIMEOUT_MS, "Gortex did not list its tools within 30 s")).tools;
      const options = new Map<GortexToolName, Set<string>>();
      for (const tool of listed) {
        const name = GORTEX_TOOL_NAMES.find((n) => n === tool.name);
        if (name && tool.annotations?.readOnlyHint === true) options.set(name, new Set(Object.keys(tool.inputSchema.properties ?? {})));
      }
      // Snowgate stopped while Gortex was indexing.
      if (this.#state.kind !== "starting") {
        await client.close();
        return this.#state;
      }
      if (options.size === 0) {
        await client.close();
        this.#state = { kind: "off", reason: "this Gortex version has none of the queries Snowgate uses" };
      } else {
        this.#state = { kind: "ready", client, options };
      }
    } catch (err) {
      if (this.#state.kind === "starting") this.#state = { kind: "off", reason: reasonOf(err) };
    }
    return this.#state;
  }

  async call(name: GortexToolName, args: Record<string, unknown>): Promise<CallToolResult> {
    const state = this.#state;
    if (state.kind !== "ready") throw new Error(state.kind === "starting" ? "Gortex is still indexing the folder. Try again in a minute." : `Gortex is off: ${state.reason}.`);
    const options = state.options.get(name);
    if (!options) throw new Error(`This Gortex version has no ${name}.`);
    // Short answers: one line per result, capped by Gortex itself.
    const extra: Record<string, unknown> = {};
    if (options.has("compact")) extra.compact = true;
    if (options.has("max_bytes")) extra.max_bytes = ANSWER_MAX_BYTES;
    const result = await withTimeout(state.client.callTool({ name, arguments: { ...args, ...extra } }), CALL_TIMEOUT_MS, `Gortex did not answer ${name} within 40 s.`);
    return result as CallToolResult;
  }

  // Stops the daemon when a Snowgate started it and no other Snowgate uses it.
  // Rejects when that daemon does not stop, so the caller can tell the person.
  async stop(): Promise<void> {
    const state = this.#state;
    this.#state = { kind: "off", reason: "Snowgate stopped" };
    // The Gortex MCP process ends with Snowgate in any case; a failed close changes nothing.
    if (state.kind === "ready") await state.client.close().catch(() => undefined);
    // start() reports a failed launch itself; here it only matters whether a daemon came up.
    await this.#launching?.catch(() => undefined);
    if (this.#users.leave()) {
      try {
        await run(this.#command.file, [...this.#command.args, "daemon", "stop"]);
      } catch (err) {
        throw new Error(reasonOf(err));
      }
    }
  }

  async #track(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await run(this.#command.file, [...this.#command.args, "track", this.#folder, "--wait", "--wait-timeout", TRACK_TIMEOUT], { cwd: this.#folder });
        return;
      } catch (err) {
        if (attempt >= TRACK_RETRIES || !/retry shortly/.test(reasonOf(err)) || this.#state.kind !== "starting") throw err;
        await new Promise((resolve) => setTimeout(resolve, TRACK_RETRY_MS));
      }
    }
  }

  // Exit code 0 means yes; another exit code means no. A missing program throws.
  async #succeeds(args: string[]): Promise<boolean> {
    try {
      await run(this.#command.file, [...this.#command.args, ...args]);
      return true;
    } catch (err) {
      if (typeof (err as { code?: unknown }).code === "number") return false;
      throw err;
    }
  }
}

function stringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"));
}

// execFile's message is "Command failed: <command>"; Gortex's own words are in stderr.
function reasonOf(err: unknown): string {
  const stderr = (err as { stderr?: unknown }).stderr;
  if (typeof stderr !== "string") return firstLine((err as Error).message);
  // Gortex also writes JSON log lines to stderr; its reason is the "Error:" line.
  const reason = stderr.split("\n").find((l) => l.startsWith("Error:"));
  return reason ? reason.slice("Error:".length).trim() : firstLine((err as Error).message);
}

function firstLine(message: string): string {
  return message.split("\n").find((l) => l.trim() !== "")?.trim() ?? message;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}
