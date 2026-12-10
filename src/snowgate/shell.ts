// Runs one bash command for Gemini and returns its output, capped. On
// Windows the shell is Git Bash, found next to git.exe; never
// System32\bash.exe, which is WSL and sees another file system.
import { spawn, spawnSync } from "node:child_process";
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

// Commands that are still running, so Snowgate can stop them when it shuts
// down: they run in their own process group, and Ctrl+C does not reach them.
const activeCommands = new Set<number>();

export function stopActiveCommands(): void {
  for (const pid of activeCommands) killTree(pid);
  activeCommands.clear();
}

export type RunResult = { exitCode: number | null; timedOut: boolean; output: string; durationMs: number; leftoversStopped: boolean };

export function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL"); // the process group, which detached: true created
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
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
    const child = spawn(opts.bash, bashArgs(opts.command), {
      cwd: opts.cwd,
      env: opts.env,
      // stdin closed: a command that waits for input fails at once instead of hanging.
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const pid = child.pid;
    if (pid !== undefined) activeCommands.add(pid);
    const buffer = new OutputBuffer();
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder("utf8");
      stream.on("data", (data: Buffer) => buffer.push(decoder.write(data)));
      stream.on("end", () => buffer.push(decoder.end()));
    }

    let timedOut = false;
    let exitCode: number | null = null;
    let leftoversStopped = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (pid !== undefined) activeCommands.delete(pid);
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ exitCode, timedOut, output: buffer.text(), durationMs: Date.now() - started, leftoversStopped });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killTree(child.pid);
    }, opts.timeoutMs);
    let grace: NodeJS.Timeout | undefined;

    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      exitCode = code;
      // A process left running in the background holds the pipes open. It is
      // stopped: run_command is for commands that end; start_process keeps servers.
      grace = setTimeout(() => {
        leftoversStopped = true;
        if (child.pid !== undefined) killTree(child.pid);
        child.stdout.destroy();
        child.stderr.destroy();
        finish();
      }, PIPE_GRACE_MS);
    });
    child.once("close", finish);
  });
}
