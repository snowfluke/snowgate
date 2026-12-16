// snowgate <folder> --aistudio: serves the Snowgate browser extension in
// Google AI Studio. No tunnel and no OAuth: the endpoint listens on
// 127.0.0.1 only, and the extension proves itself with a saved key.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { createAiStudioApp } from "../aistudio/app.ts";
import { loadOrCreateKey } from "../aistudio/key.ts";
import { ContextStore } from "../snowgate/context/store.ts";
import { findShell, locateGit } from "../snowgate/shell.ts";
import { CONTEXT_DIR } from "./config.ts";
import { preflight } from "./preflight.ts";
import { onStopSignal } from "./signals.ts";
import { important } from "./style.ts";
import { createToolDeps, terminalLog, type Stops } from "./toolDeps.ts";

// Not 8000, so the Gemini app's Snowgate can run at the same time. The
// extension's manifest names this port.
export const AISTUDIO_PORT = 8001;
const KEY_PATH = path.join(os.homedir(), ".snowgate", "aistudio-key");

function printRunning(folder: string, key: string): void {
  console.log(`
Snowgate is running for Google AI Studio.
Folder: ${folder}

Paste this key into the Snowgate extension, under Key:
  ${important(key, "tempel kunci ini di ekstensi Snowgate")}
Then open a prompt in aistudio.google.com. In the extension, click Load tools into this prompt and turn on Answer function calls.

Press Ctrl+C to stop. The extension then loses access until you start again.
`);
}

export async function runAiStudio(folderArg: string): Promise<number> {
  const folderInput = path.resolve(folderArg);
  const shell = findShell(process.platform, locateGit());
  const problems = await preflight(folderInput, AISTUDIO_PORT, undefined, shell);
  if (problems.length > 0) {
    console.error("Snowgate cannot start yet:\n");
    for (const p of problems) console.error(`✗ ${p.what}\n  Fix: ${p.fix}\n`);
    return 1;
  }
  const folder = fs.realpathSync.native(folderInput);
  let context: ContextStore;
  let key: string;
  try {
    context = ContextStore.load(CONTEXT_DIR, folder);
    key = loadOrCreateKey(KEY_PATH);
  } catch (err) {
    console.error(`Snowgate cannot start yet:\n\n✗ ${(err as Error).message}\n`);
    return 1;
  }

  const stops: Stops = [];
  const stopAll = async () => {
    for (const stop of stops.reverse()) await stop();
  };
  try {
    const deps = createToolDeps({ folder, shell, context, stops, approvalPlace: "AI Studio" });
    const app = createAiStudioApp({ deps, key, port: AISTUDIO_PORT, log: terminalLog });
    const server = await new Promise<Server>((resolve, reject) => {
      const s = app.listen(AISTUDIO_PORT, "127.0.0.1", () => resolve(s));
      s.once("error", reject);
    });
    stops.push(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );
  } catch (err) {
    console.error(`\nSnowgate could not start.\n${(err as Error).message}\n`);
    await stopAll();
    return 1;
  }

  return new Promise<number>((resolve) => {
    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      await stopAll();
      resolve(0);
    };
    onStopSignal(() => void shutdown());
    // Printed only after the Ctrl+C handler exists.
    printRunning(folder, key);
  });
}
