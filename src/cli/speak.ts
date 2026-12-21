// snowgate speak: hands a text to the Snowgate that runs with --aistudio, and
// waits until the person's Run in AI Studio made the file. Progress goes to
// stderr and only the file's path to stdout, so a script can use the path.
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AISTUDIO_KEY_PATH } from "../aistudio/key.ts";
import type { SpeechState } from "../aistudio/speech.ts";
import { AISTUDIO_PORT } from "./args.ts";

const POLL_MS = 1000;
const SPEECH_PAGE = "https://aistudio.google.com/generate-speech";
const START_FIRST = "Snowgate is not running for AI Studio. Start it in another terminal with: snowgate <folder> --aistudio";

class SpeakError extends Error {}

async function request<T>(key: string, method: string, route: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${AISTUDIO_PORT}/aistudio/speech${route}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new SpeakError(START_FIRST);
  }
  if (res.ok) return (await res.json()) as T;
  const answer = (await res.json().catch(() => ({}))) as { error?: string };
  throw new SpeakError(answer.error ?? `Snowgate answered ${res.status}. If you updated Snowgate, restart the one that runs with --aistudio.`);
}

export async function runSpeak(args: { text: string; out: string; voice: string | undefined; style: string | undefined }): Promise<number> {
  try {
    if (!fs.existsSync(AISTUDIO_KEY_PATH)) throw new SpeakError(START_FIRST);
    const key = fs.readFileSync(AISTUDIO_KEY_PATH, "utf8").trim();
    const { id } = await request<{ id: string }>(key, "POST", "", { text: args.text, voice: args.voice, style: args.style, out: path.resolve(args.out) });
    console.error(`Open ${SPEECH_PAGE} in the browser with the Snowgate extension. When the text is filled in, click Run.`);

    // Only Ctrl+C cancels. When a coding agent's time limit ends this process
    // another way, the clip keeps waiting and is still saved after Run.
    let cancelled = false;
    process.once("SIGINT", () => {
      cancelled = true;
    });
    for (;;) {
      if (cancelled) {
        await request(key, "DELETE", `/${id}`);
        console.error("Cancelled.");
        return 130;
      }
      const state = await request<SpeechState>(key, "GET", `/${id}`);
      switch (state.kind) {
        case "waiting":
        case "saving":
          await sleep(POLL_MS);
          continue;
        case "done":
          console.error(`Saved ${state.seconds.toFixed(1)} s of speech. Voice: ${state.voice}. Style: ${state.style || "none"}.`);
          console.log(state.file);
          return 0;
        case "failed":
          throw new SpeakError(state.error);
        case "cancelled":
          throw new SpeakError("The clip was cancelled.");
      }
    }
  } catch (err) {
    if (!(err instanceof SpeakError)) throw err;
    console.error(err.message);
    return 1;
  }
}
