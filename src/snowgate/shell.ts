// Runs one bash command for Gemini and returns its output, capped. On
// Windows the shell is Git Bash, found next to git.exe; never
// System32\bash.exe, which is WSL and sees another file system.
import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { cutMiddle } from "./output.ts";

// Task 3 probe: Gemini waited 55 s for a call and gave up at 60 s.
export const MAX_COMMAND_SECONDS = 45;
export const DEFAULT_COMMAND_SECONDS = 30;
export const OUTPUT_MAX_CHARS = 30_000;
const OUTPUT_HINT = "redirect the output to a file and read_file it";
// After bash exits, a background child can keep the output pipes open.
const PIPE_GRACE_MS = 500;
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export type ShellInfo = { kind: "bash"; path: string } | { kind: "missing"; fix: string };

export const GIT_BASH_FIX = "Run: winget install Git.Git";

// gitPath is where git.exe was found: <Git>\cmd, <Git>\bin or <Git>\mingw64\bin.
export function findShell(platform: NodeJS.Platform, gitPath: string | undefined): ShellInfo {
  if (platform !== "win32") return { kind: "bash", path: "/bin/bash" };
  if (!gitPath) return { kind: "missing", fix: GIT_BASH_FIX };
  let root = path.win32.dirname(path.win32.dirname(gitPath));
  if (path.win32.basename(root).toLowerCase() === "mingw64") root = path.win32.dirname(root);
  return { kind: "bash", path: path.win32.join(root, "bin", "bash.exe") };
}

// No startup files: Git Bash on Windows otherwise reads ~/.bashrc even for
// bash -c, and any error in it lands in every command's output. Commands
// still get PATH from the terminal that started Snowgate.
export function bashArgs(command: string): string[] {
  return ["--noprofile", "--norc", "-c", command];
}

export function locateGit(): string | undefined {
  if (process.platform !== "win32") return undefined;
  const result = spawnSync("where", ["git"], { encoding: "utf8" });
  if (result.status !== 0) return undefined;
  return result.stdout.split(/\r?\n/).find((line) => line.trim() !== "")?.trim();
}

export type RunResult = { exitCode: number | null; timedOut: boolean; output: string; durationMs: number; leftoversStopped: boolean };

const PID_MARKER = "__SNOWGATE_PID__=";
const DIGITS = /^\d+$/;

// A bash command that runs, with one way to stop it and every process it started.
export type BashProcess = { child: ChildProcessByStdio<null, Readable, Readable>; kill(): void };

// Starts a command in bash. On macOS and Linux it gets its own process group,
// and kill() signals the group. On Windows, taskkill cannot follow Git Bash's
// children, because they are not Windows children of the bash.exe launcher;
// so bash first prints its own MSYS process id, which leads its process group,
// and kill() stops that group from inside Git Bash (checked on Windows 11).
export function spawnBash(opts: { bash: string; command: string; cwd: string; env: NodeJS.ProcessEnv; onOutput: (text: string) => void }): BashProcess {
  const windows = process.platform === "win32";
  const command = windows ? `printf '${PID_MARKER}%s\\n' "$$"\n${opts.command}` : opts.command;
  const child = spawn(opts.bash, bashArgs(command), {
    cwd: opts.cwd,
    env: opts.env,
    // stdin closed: a command that waits for input fails at once instead of hanging.
    stdio: ["ignore", "pipe", "pipe"],
    detached: !windows,
    windowsHide: true,
  });

  let msysPid: string | undefined;
  let beforeMarker: string | undefined = windows ? "" : undefined;
  const out = new StringDecoder("utf8");
  const emitStdout = (text: string) => {
    if (beforeMarker === undefined) {
      if (text !== "") opts.onOutput(text);
      return;
    }
    beforeMarker += text;
    const newline = beforeMarker.indexOf("\n");
    if (newline < 0) return;
    const first = beforeMarker.slice(0, newline).trim();
    const rest = beforeMarker.slice(newline + 1);
    const id = first.startsWith(PID_MARKER) ? first.slice(PID_MARKER.length) : "";
    msysPid = DIGITS.test(id) ? id : undefined;
    beforeMarker = undefined;
    emitStdout(msysPid ? rest : `${first}\n${rest}`);
  };
  child.stdout.on("data", (data: Buffer) => emitStdout(out.write(data)));
  child.stdout.on("end", () => {
    emitStdout(out.end());
    if (beforeMarker) opts.onOutput(beforeMarker);
    beforeMarker = undefined;
  });
  const err = new StringDecoder("utf8");
  child.stderr.on("data", (data: Buffer) => opts.onOutput(err.write(data)));
  child.stderr.on("end", () => opts.onOutput(err.end()));

  const kill = () => {
    if (!windows) {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      }
      return;
    }
    if (msysPid) {
      // Native programs in the group (npm, node) have intact Windows trees
      // below them, so taskkill /T reaches their children (cmd, the server).
      for (const winpid of windowsPidsInGroup(opts.bash, msysPid)) {
        spawnSync("taskkill", ["/T", "/F", "/PID", winpid], { stdio: "ignore", windowsHide: true });
      }
      spawnSync(opts.bash, bashArgs(`kill -9 -- -${msysPid} 2>/dev/null`), { stdio: "ignore", windowsHide: true });
    }
    if (child.pid !== undefined) spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true });
  };
  return { child, kill };
}

// Git Bash's ps -l lists PID PPID PGID WINPID …, sometimes after a one-letter
// status. On Windows, Git Bash forks through a helper process that exits, so
// the Windows parent links break; Git Bash itself still knows the group.
function windowsPidsInGroup(bash: string, pgid: string): string[] {
  const listing = spawnSync(bash, bashArgs("ps -l"), { encoding: "utf8", windowsHide: true }).stdout ?? "";
  const pids: string[] = [];
  for (const line of listing.split("\n").slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== undefined && !DIGITS.test(cols[0])) cols.shift();
    if (cols[2] === pgid && cols[3] !== undefined && DIGITS.test(cols[3])) pids.push(cols[3]);
  }
  return pids;
}

// Commands that are still running, so Snowgate can stop them when it shuts
// down: they run in their own process group, and Ctrl+C does not reach them.
const activeCommands = new Set<BashProcess>();

export function stopActiveCommands(): void {
  for (const proc of activeCommands) proc.kill();
  activeCommands.clear();
}

// Keeps the first third and a rolling end of the output, so a command that
// prints gigabytes cannot fill memory.
class OutputBuffer {
  private head = "";
  private tail = "";
  private total = 0;
  private readonly headMax = Math.floor(OUTPUT_MAX_CHARS / 3);
  private readonly tailKeep = OUTPUT_MAX_CHARS * 2;

  push(chunk: string): void {
    this.total += chunk.length;
    let rest = chunk;
    if (this.head.length < this.headMax && this.tail === "") {
      const take = rest.slice(0, this.headMax - this.head.length);
      this.head += take;
      rest = rest.slice(take.length);
    }
    if (rest === "") return;
    this.tail += rest;
    if (this.tail.length > this.tailKeep * 2) this.tail = this.tail.slice(-this.tailKeep);
  }

  text(): string {
    const kept = this.head + this.tail;
    const dropped = this.total - kept.length;
    const clean = kept.replace(ANSI, "");
    return cutMiddle(clean, OUTPUT_MAX_CHARS, OUTPUT_HINT, dropped);
  }
}

export function runShell(opts: { bash: string; command: string; cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<RunResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const buffer = new OutputBuffer();
    const proc = spawnBash({ ...opts, onOutput: (text) => buffer.push(text) });
    const { child } = proc;
    activeCommands.add(proc);

    let timedOut = false;
    let exitCode: number | null = null;
    let leftoversStopped = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      activeCommands.delete(proc);
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ exitCode, timedOut, output: buffer.text(), durationMs: Date.now() - started, leftoversStopped });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, opts.timeoutMs);
    let grace: NodeJS.Timeout | undefined;

    child.once("error", (err) => {
      clearTimeout(timer);
      activeCommands.delete(proc);
      reject(err);
    });
    child.once("exit", (code) => {
      exitCode = code;
      // A process left running in the background holds the pipes open. It is
      // stopped: run_command is for commands that end; start_process keeps servers.
      grace = setTimeout(() => {
        leftoversStopped = true;
        proc.kill();
        child.stdout.destroy();
        child.stderr.destroy();
        finish();
      }, PIPE_GRACE_MS);
    });
    child.once("close", finish);
  });
}
