// Runs the ngrok CLI as a child process to give the local server a public
// https URL, and reads that URL from ngrok's JSON log.
import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";

export type NgrokLogEvent = { kind: "url"; url: string } | { kind: "error"; message: string };

const START_TIMEOUT_MS = 20_000;
const CONTROL_CHARS = /\r/g;
// ngrok's own error codes (bad authtoken, session limit) will not pass by
// themselves; other error lines are network trouble that ngrok retries.
const NGROK_ERROR_CODE = /ERR_NGROK_\d+/;

export function ngrokInstallFix(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "Run: brew install ngrok";
  if (platform === "win32") return "Run: winget install ngrok.ngrok";
  return "Install it from https://ngrok.com/download";
}

export function ngrokArgs(opts: { port: number; domain?: string }): string[] {
  // --inspect=false: ngrok's local inspector at 127.0.0.1:4040 would keep a
  // copy of every request, with tokens, secrets and approval codes.
  const args = ["http", `127.0.0.1:${opts.port}`, "--inspect=false", "--log", "stdout", "--log-format", "json"];
  if (opts.domain) args.push("--url", `https://${opts.domain}`);
  return args;
}

export function parseNgrokLogLine(line: string): NgrokLogEvent | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof entry !== "object" || entry === null) return undefined;
  const { msg, url, lvl, err } = entry as Record<string, unknown>;
  if (msg === "started tunnel" && typeof url === "string") return { kind: "url", url };
  if ((lvl === "eror" || lvl === "crit") && typeof err === "string") {
    return { kind: "error", message: err.replace(CONTROL_CHARS, "").trim() };
  }
  return undefined;
}

export function startNgrok(opts: { port: number; domain?: string }): Promise<{ publicUrl: URL; child: ChildProcess }> {
  const child = spawn("ngrok", ngrokArgs(opts), { stdio: ["ignore", "pipe", "pipe"] });

  return new Promise((resolve, reject) => {
    // ngrok logs passing network errors and retries by itself, so an error line
    // is only the reason, reported when ngrok exits or the wait times out.
    let lastError: string | undefined;
    const reason = () => (lastError ? `\nngrok said: ${lastError}` : "");
    const fail = (message: string) => {
      clearTimeout(timer);
      child.kill();
      reject(new Error(message));
    };
    const timer = setTimeout(
      () =>
        fail(`ngrok did not open a tunnel within ${START_TIMEOUT_MS / 1000} seconds. Check your internet connection, then start again.${reason()}`),
      START_TIMEOUT_MS,
    );

    child.once("error", (err: NodeJS.ErrnoException) => {
      fail(
        err.code === "ENOENT"
          ? `ngrok is not installed. ${ngrokInstallFix()}, then run: ngrok config add-authtoken <token>`
          : `ngrok could not start: ${err.message}`,
      );
    });
    child.once("exit", (code) => fail(`ngrok stopped before the tunnel opened (exit code ${code}).${reason()}`));

    const lines = readline.createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      const event = parseNgrokLogLine(line);
      if (event?.kind === "url") {
        clearTimeout(timer);
        child.removeAllListeners("exit");
        lines.close();
        // Keep draining stdout so ngrok never blocks on a full pipe.
        child.stdout.resume();
        resolve({ publicUrl: new URL(event.url), child });
      } else if (event?.kind === "error") {
        lastError = event.message;
        if (NGROK_ERROR_CODE.test(event.message)) fail(`ngrok refused to start: ${event.message}`);
      }
    });
  });
}
