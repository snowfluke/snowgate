// How often write_file replaced the same file lately. A model that is stuck
// writes one file again and again: on 2026-12-16, Gemini wrote the last part
// of a base64-copied ZIP 119 times in 42 minutes, and every call logged ok
// (issue #12). The write still happens; past the limit, the result tells
// Gemini to stop and tell the user, and the terminal says so too.
//
// ponytail: 5 writes in 10 minutes is a first estimate from one report.
// Raise it if ordinary work, such as rewriting a generated file, trips it.
export const REPEAT_WINDOW_MS = 10 * 60_000;
export const REPEAT_LIMIT = 5;

export class RepeatWrites {
  readonly #now: () => number;
  readonly #writes = new Map<string, number[]>();

  constructor(now: () => number) {
    this.#now = now;
  }

  // Records one write of the file and returns how many fall in the window.
  record(file: string): number {
    const now = this.#now();
    const recent = (this.#writes.get(file) ?? []).filter((at) => now - at <= REPEAT_WINDOW_MS);
    recent.push(now);
    this.#writes.set(file, recent);
    return recent.length;
  }
}

export function repeatNote(shownPath: string, count: number): string {
  return `Note from Snowgate: you have written ${shownPath} ${count} times in the last ${REPEAT_WINDOW_MS / 60_000} minutes. If you are stuck, stop and tell the user what the problem is.`;
}
