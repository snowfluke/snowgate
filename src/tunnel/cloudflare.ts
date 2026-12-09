// Runs a named Cloudflare Tunnel as a child process, so a hostname on the
// person's own Cloudflare domain reaches the local server. The one-time
// setup (login, create, DNS route) is `supergateway-gemini setup-cloudflare`.
import { spawn } from "node:child_process";
import readline from "node:readline";
import type { Tunnel } from "./tunnel.ts";

export const TUNNEL_NAME = "supergateway-gemini";

export function cloudflaredInstallFix(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "Run: brew install cloudflared";
  if (platform === "win32") return "Run: winget install --id Cloudflare.cloudflared";
  return "Install it from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/";
}
const START_TIMEOUT_MS = 30_000;

export type CloudflaredLogEvent = { kind: "connected" } | { kind: "error"; message: string };

export function cloudflaredRunArgs(opts: { port: number }): string[] {
  // --loglevel stays at the default "info": "debug" logs request headers,
  // which carry Gemini's access tokens.
  return ["tunnel", "--no-autoupdate", "--output", "json", "run", "--url", `http://127.0.0.1:${opts.port}`, TUNNEL_NAME];
}

export function parseCloudflaredLine(line: string): CloudflaredLogEvent | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof entry !== "object" || entry === null) return undefined;
  const { level, message, error } = entry as Record<string, unknown>;
  if (typeof message === "string" && message.startsWith("Registered tunnel connection")) return { kind: "connected" };
  if ((level === "error" || level === "fatal") && typeof message === "string") {
    return { kind: "error", message: typeof error === "string" ? `${message}: ${error}` : message };
  }
  return undefined;
}

export function startCloudflare(opts: { port: number; hostname: string }): Promise<Tunnel> {
  const child = spawn("cloudflared", cloudflaredRunArgs(opts), { stdio: ["ignore", "pipe", "pipe"] });

  return new Promise((resolve, reject) => {
    // cloudflared retries a failed connection by itself, so an error line is
    // only the reason, reported when it exits or the wait times out.
    let lastError: string | undefined;
    const reason = () => (lastError ? `\ncloudflared said: ${lastError}` : "");
    const fail = (message: string) => {
      clearTimeout(timer);
      child.kill();
      reject(new Error(message));
    };
    const timer = setTimeout(
      () => fail(`The Cloudflare tunnel did not connect within ${START_TIMEOUT_MS / 1000} seconds. Check your internet connection, then start again.${reason()}`),
      START_TIMEOUT_MS,
    );
    child.once("error", (err: NodeJS.ErrnoException) => {
      fail(err.code === "ENOENT" ? `cloudflared is not installed. ${cloudflaredInstallFix()}` : `cloudflared could not start: ${err.message}`);
    });
    child.once("exit", (code) =>
      fail(`cloudflared stopped before the tunnel connected (exit code ${code}). If you have not done the setup, run: supergateway-gemini setup-cloudflare ${opts.hostname}${reason()}`),
    );

    // cloudflared writes its log to stderr.
    const lines = readline.createInterface({ input: child.stderr });
    lines.on("line", (line) => {
      const event = parseCloudflaredLine(line);
      if (event?.kind === "connected") {
        clearTimeout(timer);
        child.removeAllListeners("exit");
        lines.close();
        // Keep draining both pipes so cloudflared never blocks on a full one.
        child.stderr.resume();
        child.stdout.resume();
        resolve({ publicUrl: new URL(`https://${opts.hostname}`), child });
      } else if (event?.kind === "error") {
        lastError = event.message;
      }
    });
    child.stdout.resume();
  });
}
