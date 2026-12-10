// Command approvals: the step where the person allows one exact command that
// the guard said needs their OK. The person approves in Gemini's own card:
// Gemini calls a tool named approve_command_<id>, and Gemini asks before it
// runs it. The id changes after every call, so "Always allow" on one approval
// never carries over to the next (checked live with Gemini on 2026-12-10).
//
// State machine (see the design doc, "Command approvals"):
//   (none)  → pending   run_command or start_process with a "confirm" verdict; at most 5 pending, the oldest expires first
//   pending → pending   the same command asked again: the entry is refreshed, the terminal prints a reminder
//   pending → approved  the approval tool is called with the same command, under 5 minutes; the command runs once
//   pending → expired   5 minutes after the last request, or pushed out as the oldest of 6
// approved and expired are terminal: the entry leaves the map.
import crypto from "node:crypto";
import { terminalSafe } from "./output.ts";

export const APPROVAL_TTL_MS = 5 * 60_000;
export const MAX_PENDING_APPROVALS = 5;
const TOOL_PREFIX = "approve_command_";

// What runs once the person approves: the same tool call, with its options.
export type PendingCommand = { tool: "run_command"; timeoutSeconds: number } | { tool: "start_process"; name: string | undefined };

export type ApprovalNotice =
  | { kind: "requested"; command: string; reason: string; at: Date }
  | { kind: "reminder"; command: string; at: Date }
  | { kind: "approved"; command: string; at: Date };

export type TakeResult = { kind: "approved"; pending: PendingCommand } | { kind: "not_pending" };

type Entry = { pending: PendingCommand; reason: string; requestedAt: number };

export class CommandApprovals {
  readonly #now: () => number;
  readonly #onNotice: (n: ApprovalNotice) => void;
  // Keyed by the exact command string; Map keeps insertion order, so the first key is the oldest.
  readonly #entries = new Map<string, Entry>();
  #toolId = crypto.randomBytes(3).toString("hex");

  constructor(opts: { now: () => number; onNotice: (n: ApprovalNotice) => void }) {
    this.#now = opts.now;
    this.#onNotice = opts.onNotice;
  }

  // The approval tool's current name. Each MCP request registers it under this name.
  toolName(): string {
    return `${TOOL_PREFIX}${this.#toolId}`;
  }

  request(command: string, reason: string, pending: PendingCommand): void {
    this.#sweepExpired();
    const at = new Date(this.#now());
    const known = this.#entries.has(command);
    this.#entries.delete(command); // re-inserted below, as the newest
    if (!known && this.#entries.size >= MAX_PENDING_APPROVALS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(command, { pending, reason, requestedAt: at.getTime() });
    this.#onNotice(known ? { kind: "reminder", command, at } : { kind: "requested", command, reason, at });
  }

  // Called by the approval tool, after the person allowed it in Gemini's
  // card. Every call renames the tool, whatever the outcome.
  take(command: string): TakeResult {
    this.#toolId = crypto.randomBytes(3).toString("hex");
    this.#sweepExpired();
    const entry = this.#entries.get(command);
    if (!entry) return { kind: "not_pending" };
    this.#entries.delete(command);
    this.#onNotice({ kind: "approved", command, at: new Date(this.#now()) });
    return { kind: "approved", pending: entry.pending };
  }

  #sweepExpired(): void {
    const now = this.#now();
    for (const [command, entry] of this.#entries) {
      if (now - entry.requestedAt >= APPROVAL_TTL_MS) this.#entries.delete(command);
    }
  }
}

function clock(date: Date): string {
  return date.toTimeString().slice(0, 8);
}

// The terminal lines for a notice. The command is printed in full, never cut:
// it may run with the full environment, and the person may want to check
// exactly what Gemini's card approves. terminalSafe keeps it from hiding parts of itself.
export function formatApprovalNotice(n: ApprovalNotice): string {
  switch (n.kind) {
    case "requested":
      return [
        `[${clock(n.at)}] Gemini wants to run: ${terminalSafe(n.command)}`,
        `  Why it needs your OK: ${terminalSafe(n.reason)}`,
        "  It runs only if you click Allow in Gemini's card.",
      ].join("\n");
    case "reminder":
      return `[${clock(n.at)}] Gemini asks again to run: ${terminalSafe(n.command)}`;
    case "approved":
      return `[${clock(n.at)}] Approved in Gemini's card, now running: ${terminalSafe(n.command)}`;
  }
}
