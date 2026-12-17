// The tunnel of the last start that worked, so the next start needs only the
// folder. Gemini's approvals belong to the public address, so keeping the
// address also keeps Gemini connected.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writePrivateFile } from "../privateFile.ts";
import { HOSTNAME } from "./args.ts";
import type { TunnelChoice } from "../tunnel/tunnel.ts";

export const CONFIG_PATH = path.join(os.homedir(), ".snowgate", "config.json");
// Memory lives outside the project, so it never ends up in a commit.
export const CONTEXT_DIR = path.join(os.homedir(), ".snowgate", "projects");
// The Snowgates on this computer that use the Gortex daemon (src/snowgate/gortexUsers.ts).
export const GORTEX_USERS_DIR = path.join(os.homedir(), ".snowgate", "gortex");

export type SavedTunnel = { kind: "ngrok"; domain: string } | { kind: "cloudflare"; hostname: string };

const FIX = "Fix it, or delete it to choose the tunnel again with --domain or --cloudflare.";

function isHost(value: unknown): value is string {
  return typeof value === "string" && HOSTNAME.test(value);
}

function asSavedTunnel(value: unknown): SavedTunnel | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const file = value as { version?: unknown; tunnel?: unknown };
  if (file.version !== 1 || typeof file.tunnel !== "object" || file.tunnel === null) return undefined;
  const t = file.tunnel as { kind?: unknown; domain?: unknown; hostname?: unknown };
  if (t.kind === "ngrok" && isHost(t.domain)) return { kind: "ngrok", domain: t.domain };
  if (t.kind === "cloudflare" && isHost(t.hostname)) return { kind: "cloudflare", hostname: t.hostname };
  return undefined;
}

export function loadSavedTunnel(filePath: string): SavedTunnel | undefined {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`The settings file ${filePath} is not valid JSON (${(err as Error).message}). ${FIX}`);
  }
  const tunnel = asSavedTunnel(value);
  if (!tunnel) throw new Error(`The settings file ${filePath} has an unknown format. ${FIX}`);
  return tunnel;
}

export function saveTunnel(filePath: string, tunnel: SavedTunnel): void {
  writePrivateFile(filePath, `${JSON.stringify({ version: 1, tunnel }, null, 2)}\n`);
}

export type TunnelPick = { choice: TunnelChoice; from: "flag" | "saved" | "default"; save: SavedTunnel | undefined };

// A flag wins over the saved tunnel, and the saved tunnel over a random ngrok
// URL. Only a flag that names a domain or hostname is saved.
export function chooseTunnel(flag: TunnelChoice | "saved", saved: SavedTunnel | undefined): TunnelPick {
  if (flag === "saved") return saved ? { choice: saved, from: "saved", save: undefined } : { choice: { kind: "ngrok" }, from: "default", save: undefined };
  if (flag.kind === "cloudflare") return { choice: flag, from: "flag", save: { kind: "cloudflare", hostname: flag.hostname } };
  return { choice: flag, from: "flag", save: flag.domain ? { kind: "ngrok", domain: flag.domain } : undefined };
}

export function savedTunnelLine(saved: SavedTunnel): string {
  const what = saved.kind === "ngrok" ? `domain ${saved.domain}` : `Cloudflare hostname ${saved.hostname}`;
  return `Using the saved ${what}. To use another one, pass --domain, --cloudflare or --random-url.`;
}

// A flag replaces the saved tunnel, so the file is read only without one:
// a bad file then never blocks a start that names its tunnel.
export function pickTunnel(flag: TunnelChoice | "saved", filePath: string): { pick: TunnelPick; saved: SavedTunnel | undefined } {
  const saved = flag === "saved" ? loadSavedTunnel(filePath) : undefined;
  return { pick: chooseTunnel(flag, saved), saved };
}

export function setupDoneLine(hostname: string, saved: boolean): string {
  return saved
    ? "The next start uses this hostname. Start Snowgate with:\n  snowgate <folder>"
    : `Start Snowgate with:\n  snowgate <folder> --cloudflare ${hostname}`;
}
