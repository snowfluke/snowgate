// The command line's side of a speech clip: hands it to the Snowgate on
// AISTUDIO_PORT, which can be this process or another one, and waits for it.
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { SpeechRequest, SpeechState } from "../aistudio/speech.ts";
import { AISTUDIO_PORT } from "./args.ts";

export const SPEECH_PAGE = "https://aistudio.google.com/generate-speech";
const POLL_MS = 500;
const NAME_LENGTH = 40;

// A reason written for the person or agent who asked for the clip.
export class SpeakError extends Error {}
export class NotRunningError extends SpeakError {}

export type FinalState = Exclude<SpeechState, { kind: "waiting" | "saving" }>;

export class SpeechClient {
  readonly #key: string;

  constructor(key: string) {
    this.#key = key;
  }

  status(): Promise<{ folder: string; pageOpen: boolean }> {
    return this.#request("GET", "");
  }

  submit(clip: SpeechRequest): Promise<{ id: string; file: string }> {
    return this.#request("POST", "", clip);
  }

  cancel(id: string): Promise<SpeechState> {
    return this.#request("DELETE", `/${id}`);
  }

  // Waits until the clip is final. A cancel that comes too late, because the
  // clip is being saved, still ends with the saved clip.
  async wait(id: string, cancelled: () => boolean): Promise<FinalState> {
    let asked = false;
    for (;;) {
      if (cancelled() && !asked) {
        asked = true;
        await this.cancel(id).catch((err: unknown) => {
          if (err instanceof NotRunningError) throw err;
        });
      }
      const state = await this.#request<SpeechState>("GET", `/${id}`);
      if (state.kind !== "waiting" && state.kind !== "saving") return state;
      await sleep(POLL_MS);
    }
  }

  async #request<T>(method: string, route: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`http://127.0.0.1:${AISTUDIO_PORT}/aistudio/speech${route}`, {
        method,
        headers: { authorization: `Bearer ${this.#key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new NotRunningError("Snowgate is not running for speech clips.");
    }
    if (res.ok) return (await res.json()) as T;
    if (res.status === 401) throw new SpeakError(`A Snowgate with another key runs on port ${AISTUDIO_PORT}. Stop it, then try again.`);
    const answer = (await res.json().catch(() => ({}))) as { error?: string };
    throw new SpeakError(answer.error ?? `Port ${AISTUDIO_PORT} answered ${res.status}. If an older Snowgate runs there, stop it and start it again.`);
  }
}

// "Welcome to my <laugh> project!" → welcome-to-my-project.wav, or -2 when that is taken.
export function suggestFile(text: string, folder: string): string {
  const words = text
    .replace(/<[^>]*>/g, " ")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  let name = "";
  for (const word of words) {
    if (name.length + word.length + 1 > NAME_LENGTH) break;
    name += name ? `-${word}` : word;
  }
  name ||= "clip";
  for (let n = 1; ; n++) {
    const file = `${name}${n === 1 ? "" : `-${n}`}.wav`;
    if (!fs.existsSync(path.join(folder, file))) return file;
  }
}

export function savedLine(state: Extract<SpeechState, { kind: "done" }>): string {
  return `Saved ${state.seconds.toFixed(1)} s of speech. Voice: ${state.voice}. Style: ${state.style || "none"}.`;
}
