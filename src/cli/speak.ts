// snowgate speak "<text>": one clip, for scripts and coding agents. It never
// asks anything. Progress goes to stderr and only the file's path to stdout.
import fs from "node:fs";
import path from "node:path";
import { AISTUDIO_KEY_PATH } from "../aistudio/key.ts";
import { NotRunningError, savedLine, SpeakError, SPEECH_PAGE, SpeechClient, suggestFile } from "./speechClient.ts";

function startFirst(): string {
  return `Snowgate is not running for speech clips. The person must run this in a terminal in ${process.cwd()} and keep it open: snowgate speak`;
}

export async function runSpeak(args: { text: string; out: string | undefined; voice: string | undefined; style: string | undefined }): Promise<number> {
  try {
    if (!fs.existsSync(AISTUDIO_KEY_PATH)) throw new NotRunningError();
    const client = new SpeechClient(fs.readFileSync(AISTUDIO_KEY_PATH, "utf8").trim());
    const { pageOpen } = await client.status();
    const { id, file } = await client.submit({ text: args.text, voice: args.voice, style: args.style, out: path.resolve(args.out ?? suggestFile(args.text, process.cwd())), autoRun: false });
    console.error(`${path.basename(file)} waits for a click on Run in AI Studio.`);
    if (!pageOpen) console.error(`The speech page is not open or not visible. The person must open ${SPEECH_PAGE} in the browser with the Snowgate extension.`);

    // Only Ctrl+C cancels. When a coding agent's time limit ends this process
    // another way, the clip keeps waiting and is still saved after Run.
    let cancelled = false;
    process.once("SIGINT", () => {
      cancelled = true;
    });
    const state = await client.wait(id, () => cancelled);
    if (state.kind === "failed") throw new SpeakError(state.error);
    if (state.kind === "cancelled") {
      console.error("Cancelled.");
      return 130;
    }
    console.error(savedLine(state));
    console.log(state.file);
    return 0;
  } catch (err) {
    if (!(err instanceof SpeakError)) throw err;
    console.error(err instanceof NotRunningError ? startFirst() : err.message);
    return 1;
  }
}
