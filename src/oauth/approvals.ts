// Approval requests: the step where the person at the terminal proves they
// started the connection. Gemini opens /authorize in their browser, the
// terminal prints a one-time code, and the browser must send that code back.
//
// State machine (see the design doc, "Approval request"):
//   (none)  → pending   open(), under the pending and lock limits
//   pending → approved  submit() with the right code, under 10 minutes
//   pending → pending   submit() with a wrong code, under 5 failures
//   pending → failed    submit() with the 5th wrong code
//   pending → expired   10 minutes after open()
// approved, failed and expired are terminal: the request leaves the map.
import crypto from "node:crypto";

export const APPROVAL_TTL_MS = 10 * 60_000;
export const MAX_ATTEMPTS_PER_REQUEST = 5;
export const MAX_PENDING = 3;
export const MAX_FAILED_TOTAL = 20;

export type ApprovalRequest = {
  id: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource?: URL;
  createdAt: number;
  status: "pending" | "approved" | "failed" | "expired";
  failedAttempts: number;
};

// What the terminal must show. A wrong code or a lock may mean that a stranger
// is guessing, and only the person at the terminal can act on that.
export type ApprovalNotice =
  | { kind: "code"; code: string; redirectHost: string; createdAt: Date }
  | { kind: "wrong_code"; attemptsLeft: number; at: Date }
  | { kind: "locked"; at: Date }
  // From the provider, not from Approvals: Gemini shows its own error for a
  // refused registration, so the terminal is where the person can learn why.
  | { kind: "clients_full"; at: Date };

export type OpenResult =
  | { kind: "opened"; request: ApprovalRequest }
  | { kind: "too_many_pending" }
  | { kind: "locked" };

export type SubmitResult =
  | { kind: "approved"; request: ApprovalRequest }
  | { kind: "wrong_code"; attemptsLeft: number }
  | { kind: "failed" }
  | { kind: "expired" }
  | { kind: "unknown" }
  | { kind: "locked" };

type Entry = { request: ApprovalRequest; codeHash: Buffer };

function hashCode(code: string): Buffer {
  return crypto.createHash("sha256").update(code).digest();
}

export class Approvals {
  readonly #now: () => number;
  readonly #onNotice: (n: ApprovalNotice) => void;
  readonly #entries = new Map<string, Entry>();
  // Expired ids are remembered until restart so a late submit says "expired",
  // not "unknown". The set only grows by at most MAX_PENDING per 10 minutes.
  readonly #expiredIds = new Set<string>();
  #failedTotal = 0;

  constructor(opts: { now: () => number; onNotice: (n: ApprovalNotice) => void }) {
    this.#now = opts.now;
    this.#onNotice = opts.onNotice;
  }

  open(input: Omit<ApprovalRequest, "id" | "createdAt" | "status" | "failedAttempts">): OpenResult {
    if (this.#isLocked()) return { kind: "locked" };
    this.#sweepExpired();
    if (this.#entries.size >= MAX_PENDING) return { kind: "too_many_pending" };

    const code = crypto.randomInt(0, 100_000_000).toString().padStart(8, "0");
    const request: ApprovalRequest = {
      ...input,
      id: crypto.randomUUID(),
      createdAt: this.#now(),
      status: "pending",
      failedAttempts: 0,
    };
    this.#entries.set(request.id, { request, codeHash: hashCode(code) });
    this.#onNotice({
      kind: "code",
      code,
      redirectHost: new URL(input.redirectUri).host,
      createdAt: new Date(request.createdAt),
    });
    return { kind: "opened", request };
  }

  submit(id: string, code: string): SubmitResult {
    if (this.#isLocked()) return { kind: "locked" };
    this.#sweepExpired();
    if (this.#expiredIds.has(id)) return { kind: "expired" };
    const entry = this.#entries.get(id);
    if (!entry) return { kind: "unknown" };

    // Both sides are SHA-256 digests, so timingSafeEqual gets equal lengths
    // whatever the person typed.
    if (crypto.timingSafeEqual(hashCode(code), entry.codeHash)) {
      this.#entries.delete(id);
      entry.request.status = "approved";
      return { kind: "approved", request: entry.request };
    }

    this.#failedTotal++;
    entry.request.failedAttempts++;
    const at = new Date(this.#now());
    this.#onNotice({ kind: "wrong_code", attemptsLeft: MAX_ATTEMPTS_PER_REQUEST - entry.request.failedAttempts, at });
    if (this.#isLocked()) this.#onNotice({ kind: "locked", at });
    if (entry.request.failedAttempts >= MAX_ATTEMPTS_PER_REQUEST) {
      this.#entries.delete(id);
      entry.request.status = "failed";
      return { kind: "failed" };
    }
    return { kind: "wrong_code", attemptsLeft: MAX_ATTEMPTS_PER_REQUEST - entry.request.failedAttempts };
  }

  #isLocked(): boolean {
    return this.#failedTotal >= MAX_FAILED_TOTAL;
  }

  #sweepExpired(): void {
    const now = this.#now();
    for (const [id, entry] of this.#entries) {
      if (now - entry.request.createdAt > APPROVAL_TTL_MS) {
        entry.request.status = "expired";
        this.#entries.delete(id);
        this.#expiredIds.add(id);
      }
    }
  }
}
