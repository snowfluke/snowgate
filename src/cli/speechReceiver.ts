// The receiver: takes clips from `snowgate speak`, gives them to the browser
// extension, and saves the audio in one folder. One runs on AISTUDIO_PORT at a
// time. `snowgate receiver` keeps it open; `snowgate speak` starts one for
// itself when none runs.
import fs from "node:fs";
import type { Server } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { createSpeechApp } from "../aistudio/app.ts";
import { AISTUDIO_KEY_PATH, loadOrCreateKey } from "../aistudio/key.ts";
import { AISTUDIO_PORT } from "./args.ts";
import { checkFolder } from "./preflight.ts";
import { onStopSignal } from "./signals.ts";
import { NotRunningError, SpeakError, SPEECH_PAGE, SpeechClient } from "./speechClient.ts";
import { important } from "./style.ts";

const PAGE_WAIT_MS = 5000;

export type Receiver = {
  client: SpeechClient;
  key: string;
  folder: string;
  // own: this process runs it, so it ends with stop(). other: another terminal does.
  kind: "own" | "other";
  stop: () => void;
};

function listen(folder: string, key: string, log: (line: string) => void): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createSpeechApp({ folder, key, port: AISTUDIO_PORT, log }).listen(AISTUDIO_PORT, "127.0.0.1", () => resolve(server));
    server.once("error", (err: NodeJS.ErrnoException) =>
      reject(err.code === "EADDRINUSE" ? new SpeakError(`Port ${AISTUDIO_PORT} is in use by another program. Stop it, then start again.`) : err),
    );
  });
}

export async function findOrStartReceiver(cwd: string, log: (line: string) => void): Promise<Receiver> {
  const key = loadOrCreateKey(AISTUDIO_KEY_PATH);
  const client = new SpeechClient(key);
  try {
    return { client, key, folder: (await client.status()).folder, kind: "other", stop: () => {} };
  } catch (err) {
    if (!(err instanceof NotRunningError)) throw err;
  }
  const folder = fs.realpathSync.native(cwd);
  const server = await listen(folder, key, log);
  const stop = () => {
    server.closeAllConnections();
    server.close();
  };
  return { client, key, folder, kind: "own", stop };
}

// An open page asks for clips every 2 s. The key is shown only when nothing does.
export async function waitForPage({ client, key }: Receiver, print: (text: string) => void, stopped: () => boolean): Promise<void> {
  for (const end = Date.now() + PAGE_WAIT_MS; Date.now() < end && !stopped(); await sleep(250)) {
    if ((await client.status()).pageOpen) {
      print("AI Studio's speech page is connected.\n");
      return;
    }
  }
  if (stopped()) return;
  print(`AI Studio's speech page is not connected yet. Clips wait for it.
  1. Open ${SPEECH_PAGE} in the browser with the Snowgate extension, and keep the tab visible.
  2. If the extension asks for a key, paste this one:
     ${important(key, "tempel kunci ini di ekstensi Snowgate")}
`);
}

// snowgate receiver [<folder>]
export async function runReceiver(folder = process.cwd()): Promise<number> {
  const problem = await checkFolder(folder);
  if (problem) {
    console.error(`${problem.what} ${problem.fix}`);
    return 1;
  }
  let receiver: Receiver;
  try {
    receiver = await findOrStartReceiver(folder, (line) => console.log(line));
  } catch (err) {
    if (!(err instanceof SpeakError)) throw err;
    console.error(err.message);
    return 1;
  }
  if (receiver.kind === "other") {
    console.error(`A receiver runs already, for ${receiver.folder}. To use another folder, stop that one first.`);
    return 1;
  }
  let stopped = false;
  const done = new Promise<void>((resolve) =>
    onStopSignal(() => {
      stopped = true;
      resolve();
    }),
  );
  console.log(`The speech receiver is running. Clips are saved in ${receiver.folder}
Make clips in another terminal, or let a coding agent do it:  snowgate speak "<text>"
Press Ctrl+C to stop. Clips that still wait are then lost.
`);
  await waitForPage(receiver, (text) => console.log(text), () => stopped);
  await done;
  receiver.stop();
  return 0;
}
