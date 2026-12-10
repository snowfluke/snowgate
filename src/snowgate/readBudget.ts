// How much text Snowgate's tools returned lately. A Gemini turn that reads
// too much can lose all of it: on 2026-12-10, Gemini read about 45 files in
// 100 seconds, then answered that it had no tool access. Past the soft limit,
// results remind Gemini to answer and continue in the next message; past the
// hard limit, read_file returns an outline instead of the file.
//
// ponytail: the limits are estimates. Gemini's real per-turn limit is not
// measured yet; measure it (as the 60 s call deadline was) and set them here.
export const BUDGET_WINDOW_MS = 120_000;
export const SOFT_LIMIT_CHARS = 120_000;
export const HARD_LIMIT_CHARS = 250_000;

export class ReadBudget {
  readonly #now: () => number;
  #entries: Array<{ at: number; chars: number }> = [];

  constructor(now: () => number) {
    this.#now = now;
  }

  record(chars: number): void {
    this.#entries.push({ at: this.#now(), chars });
  }

  // Characters returned within the window. Gemini starts no clock per turn,
  // so a window stands in for "this turn".
  used(): number {
    const since = this.#now() - BUDGET_WINDOW_MS;
    this.#entries = this.#entries.filter((e) => e.at >= since);
    return this.#entries.reduce((sum, e) => sum + e.chars, 0);
  }

  overSoft(): boolean {
    return this.used() > SOFT_LIMIT_CHARS;
  }

  overHard(): boolean {
    return this.used() > HARD_LIMIT_CHARS;
  }
}

export function budgetNote(used: number): string {
  return `Note from Snowgate: the tool results in this turn add up to about ${Math.round(used / 1000)},000 characters, which is close to what one Gemini turn can hold. Answer the user now with what you have, and continue in the next message. Keep findings with update_tasks or in a file, so the next message can pick them up.`;
}
