// Confirmation codes: the step where the person at the terminal approves one
// exact command that the guard said needs their OK. The code is shown only in
// the terminal, so Gemini, or a prompt injection, has to ask the person.
//
// State machine (see the design doc, "Confirmation codes"):
//   (none)  → pending  check() of a command with no pending entry; at most 5 pending, the oldest expires first
//   pending → used     check() with the right code, under 5 minutes; the command runs once
//   pending → pending  check() without a code, or with a wrong one that is not the 3rd
//   pending → failed   check() with the 3rd wrong code
//   pending → expired  5 minutes after it was created, or pushed out as the oldest of 6
// used, failed and expired are terminal: the entry leaves the map. After 10
// wrong codes in total, every check() answers locked until Snowgate restarts.
import crypto from "node:crypto";
import { terminalSafe } from "./output.ts";

export const CONFIRM_TTL_MS = 5 * 60_000;
export const MAX_PENDING_CONFIRMATIONS = 5;
export const MAX_WRONG_PER_COMMAND = 3;
export const MAX_WRONG_TOTAL = 10;
const SPACES = /\s+/g;
const CODE_HALVES = /^(\d{3})(\d{3})$/;

export type ConfirmNotice =
  | { kind: "new"; command: string; reason: string; code: string; at: Date }
  | { kind: "reminder"; command: string; at: Date }
  | { kind: "wrong_code"; command: string; attemptsLeft: number; at: Date }
  | { kind: "locked"; at: Date };

export type ConfirmResult =
  | { kind: "run" }
  | { kind: "pending"; reason: string }
  | { kind: "wrong_code"; attemptsLeft: number }
  | { kind: "failed" }
  | { kind: "locked" };

type Entry = { codeHash: Buffer; reason: string; createdAt: number; wrong: number };

function hashCode(code: string): Buffer {
  return crypto.createHash("sha256").update(code).digest();
}

export class Confirmations {
  readonly #now: () => number;
  readonly #onNotice: (n: ConfirmNotice) => void;
  // Keyed by the exact command string; Map keeps insertion order, so the first key is the oldest.
  readonly #entries = new Map<string, Entry>();
  #wrongTotal = 0;

  constructor(opts: { now: () => number; onNotice: (n: ConfirmNotice) => void }) {
    this.#now = opts.now;
    this.#onNotice = opts.onNotice;
  }

  check(command: string, reason: string, code: string | undefined): ConfirmResult {
    if (this.#wrongTotal >= MAX_WRONG_TOTAL) return { kind: "locked" };
    this.#sweepExpired();
    const at = new Date(this.#now());
    const entry = this.#entries.get(command);
    if (!entry) return this.#open(command, reason, at);

    if (code === undefined) {
      this.#onNotice({ kind: "reminder", command, at });
      return { kind: "pending", reason: entry.reason };
    }
    // Both sides are SHA-256 digests, so timingSafeEqual gets equal lengths.
    if (crypto.timingSafeEqual(hashCode(code.replace(SPACES, "")), entry.codeHash)) {
      this.#entries.delete(command);
      return { kind: "run" };
    }

    this.#wrongTotal++;
    entry.wrong++;
    const attemptsLeft = MAX_WRONG_PER_COMMAND - entry.wrong;
    this.#onNotice({ kind: "wrong_code", command, attemptsLeft, at });
    if (this.#wrongTotal === MAX_WRONG_TOTAL) this.#onNotice({ kind: "locked", at });
    if (attemptsLeft <= 0) {
      this.#entries.delete(command);
      return { kind: "failed" };
    }
    return { kind: "wrong_code", attemptsLeft };
  }

  #open(command: string, reason: string, at: Date): ConfirmResult {
    if (this.#entries.size >= MAX_PENDING_CONFIRMATIONS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
    this.#entries.set(command, { codeHash: hashCode(code), reason, createdAt: at.getTime(), wrong: 0 });
    this.#onNotice({ kind: "new", command, reason, code, at });
    return { kind: "pending", reason };
  }

  #sweepExpired(): void {
    const now = this.#now();
    for (const [command, entry] of this.#entries) {
      if (now - entry.createdAt >= CONFIRM_TTL_MS) this.#entries.delete(command);
    }
  }
}

function clock(date: Date): string {
  return date.toTimeString().slice(0, 8);
}

// The terminal lines for a notice. The command is printed in full, never cut,
// because the person approves exactly that text, and it may run with the
// full environment. terminalSafe keeps it from hiding parts of itself.
export function formatConfirmNotice(n: ConfirmNotice): string {
  switch (n.kind) {
    case "new":
      return [
        `[${clock(n.at)}] Gemini wants to run: ${terminalSafe(n.command)}`,
        `  Why it needs your OK: ${terminalSafe(n.reason)}`,
        `  Confirmation code: ${n.code.replace(CODE_HALVES, "$1 $2")}   (valid 5 minutes, this command only)`,
      ].join("\n");
    case "reminder":
      return `[${clock(n.at)}] Gemini is still waiting for your code for: ${terminalSafe(n.command)}\n  The code shown above is still valid.`;
    case "wrong_code":
      return n.attemptsLeft > 0
        ? `[${clock(n.at)}] Gemini sent a wrong code for: ${terminalSafe(n.command)} (${n.attemptsLeft} attempts left).`
        : `[${clock(n.at)}] Gemini sent a 3rd wrong code for: ${terminalSafe(n.command)}. That code is cancelled.`;
    case "locked":
      return `[${clock(n.at)}] Confirmations are locked after ${MAX_WRONG_TOTAL} wrong codes. Commands that need your OK are blocked until you restart Snowgate.`;
  }
}
