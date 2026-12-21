// snowgate speak "<text>": one clip, for scripts and coding agents. It never
// asks anything. Progress goes to stderr and only the file's path to stdout.
import path from "node:path";
import { NotRunningError, savedLine, SpeakError, SPEECH_PAGE, suggestFile } from "./speechClient.ts";
import { findOrStartReceiver, type Receiver } from "./speechReceiver.ts";

export async function runSpeak(args: { text: string; out: string | undefined; voice: string | undefined; style: string | undefined }): Promise<number> {
  let receiver: Receiver | undefined;
  try {
    receiver = await findOrStartReceiver(process.cwd(), () => {});
    const { client, kind } = receiver;
    const { id, file } = await client.submit({ text: args.text, voice: args.voice, style: args.style, out: path.resolve(args.out ?? suggestFile(args.text, process.cwd())), autoRun: false });
    console.error(`${path.basename(file)} waits for a click on Run in AI Studio.`);
    // A page needs up to 2 s to find a receiver that has just started, so only an older one can tell.
    if (kind === "own") {
      console.error(`No receiver runs, so this command is the receiver until the clip is saved. If it ends early, the clip is lost.
The person must have ${SPEECH_PAGE} open and visible in the browser with the Snowgate extension. If the extension asks for a key, "snowgate receiver" shows it.`);
    } else if (!(await client.status()).pageOpen) {
      console.error(`The speech page is not open or not visible. The person must open ${SPEECH_PAGE} in the browser with the Snowgate extension.`);
    }

    // Only Ctrl+C cancels. When a coding agent's time limit ends this process
    // another way, a clip in another terminal's receiver keeps waiting and is still saved after Run.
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
    console.error(err instanceof NotRunningError ? "The receiver stopped before the clip was saved. Ask for the clip again." : err.message);
    return 1;
  } finally {
    receiver?.stop();
  }
}
