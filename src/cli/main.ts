#!/usr/bin/env node
// The snowgate command. It starts the tunnel (ngrok or Cloudflare,
// for the public URL) and the local server, which does OAuth and serves
// Snowgate's MCP tools at /mcp. Ctrl+C stops both.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import type { Server } from "node:http";
import { createApp } from "../app.ts";
import { GeminiOAuthProvider, MAX_CLIENTS } from "../oauth/provider.ts";
import { StateFile } from "../oauth/stateFile.ts";
import type { ApprovalNotice } from "../oauth/approvals.ts";
import { ContextStore } from "../snowgate/context/store.ts";
import { createMcpHandler } from "../snowgate/server.ts";
import { findShell, locateGit } from "../snowgate/shell.ts";
import { startCloudflare } from "../tunnel/cloudflare.ts";
import { startNgrok } from "../tunnel/ngrok.ts";
import type { Tunnel, TunnelChoice } from "../tunnel/tunnel.ts";
import { DEFAULT_PORT, parseCliArgs, SPEAK_USAGE, USAGE } from "./args.ts";
import { CONFIG_PATH, CONTEXT_DIR, pickTunnel, savedTunnelLine, saveTunnel, setupDoneLine, type SavedTunnel } from "./config.ts";
import { preflight } from "./preflight.ts";
import { runSetup } from "./setupCloudflare.ts";
import { currentPlatform, runUpdate } from "./update.ts";
import { runAiStudio } from "./runAiStudio.ts";
import { runSpeak } from "./speak.ts";
import { runSpeakSession } from "./speakSession.ts";
import { runReceiver } from "./speechReceiver.ts";
import { onStopSignal } from "./signals.ts";
import { important } from "./style.ts";
import { createToolDeps, terminalLog } from "./toolDeps.ts";
import { VERSION } from "../snowgate/version.ts";

// On Windows, Ctrl+C reaches every process in the console, so a child can exit
// (with a code, not a signal) just before this process sees the Ctrl+C.
const CTRL_C_GRACE_MS = 500;
const STATE_PATH = path.join(os.homedir(), ".snowgate", "state.json");
const CODE_HALVES = /^(\d{4})(\d{4})$/;

function clock(date: Date): string {
  return date.toTimeString().slice(0, 8);
}

function printNotice(n: ApprovalNotice): void {
  switch (n.kind) {
    case "code":
      console.log(`\n[${clock(n.createdAt)}] Gemini (${n.redirectHost}) asks to connect.`);
      console.log(`  Approval code: ${important(n.code.replace(CODE_HALVES, "$1 $2"), "ketik kode ini di halaman yang dibuka Gemini")}`);
      console.log("  Type it only on the page that opened right after you clicked Next in Gemini.\n");
      return;
    case "wrong_code":
      console.log(`\n[${clock(n.at)}] Someone typed a wrong approval code (${n.attemptsLeft} attempts left for that request).`);
      console.log("  If that was not you, someone else has your URL. Press Ctrl+C to stop.\n");
      return;
    case "locked":
      console.log(`\n[${clock(n.at)}] Approvals are locked after 20 wrong codes. Gemini apps that are already connected keep working.`);
      console.log("  To approve a new connection, press Ctrl+C and start again.\n");
      return;
    case "clients_full":
      console.log(`\n[${clock(n.at)}] A Gemini account cannot connect, because all ${MAX_CLIENTS} places for Gemini accounts are in use.`);
      console.log(`  To make room, delete ${STATE_PATH}, then connect each Gemini account again.\n`);
      return;
  }
}

function startTunnel(choice: TunnelChoice, port: number): Promise<Tunnel> {
  return choice.kind === "cloudflare"
    ? startCloudflare({ port, hostname: choice.hostname })
    : startNgrok({ port, ...(choice.domain ? { domain: choice.domain } : {}) });
}

function printRunning(folder: string, publicUrl: URL, hasStableUrl: boolean): void {
  console.log(`
Snowgate is running.
Folder: ${folder}

Paste this URL into Gemini Developer Mode, under Create new, as the MCP Server URL:
  ${important(new URL("/mcp", publicUrl).href, "salin URL ini ke Gemini")}
Leave Client ID and Client secret empty.
`);
  if (!hasStableUrl) {
    console.log(
      "This URL changes each time you start, so claim a free static domain at https://dashboard.ngrok.com/domains and pass it with --domain.\n",
    );
  }
  console.log("Press Ctrl+C to stop. Gemini then loses access until you start again.\n");
}

// The saved tunnel only saves typing, so a failed save never stops Snowgate.
function saveForNextStart(tunnel: SavedTunnel): boolean {
  try {
    saveTunnel(CONFIG_PATH, tunnel);
    return true;
  } catch (err) {
    console.log(`Snowgate could not save the tunnel for the next start (${(err as Error).message}). Pass --domain or --cloudflare again next time.\n`);
    return false;
  }
}

// The downloaded program is a Bun binary; a copy run from source with Node
// is updated with git instead.
async function update(): Promise<number> {
  const platform = currentPlatform();
  if (!process.versions.bun || !platform) {
    console.error("snowgate update replaces the downloaded program. This copy runs from source, so update it with git pull and npm install.");
    return 1;
  }
  console.log(`Snowgate ${VERSION}. Looking for a newer release.`);
  const r = await runUpdate({ fetch: globalThis.fetch, currentVersion: VERSION, binaryPath: process.execPath, platform });
  if (r.kind === "current") console.log(`Snowgate ${r.version} is the newest release.`);
  if (r.kind === "updated") console.log(`Snowgate is updated from ${r.from} to ${r.to}. Start it again to use the new version.`);
  if (r.kind === "error") console.error(r.message);
  return r.kind === "error" ? 1 : 0;
}

// snowgate update on Windows leaves the replaced program as snowgate.exe.old,
// because Windows cannot delete a running program.
function removeOldBinary(): void {
  if (process.platform !== "win32" || !process.versions.bun) return;
  fs.rmSync(`${process.execPath}.old`, { force: true });
}

async function main(argv: string[]): Promise<number> {
  removeOldBinary();
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
  if (args.kind === "help") {
    console.log(USAGE);
    return 0;
  }
  if (args.kind === "setup-cloudflare") {
    const code = await runSetup(args.hostname);
    if (code === 0) {
      const saved = saveForNextStart({ kind: "cloudflare", hostname: args.hostname });
      console.log(`${setupDoneLine(args.hostname, saved)}\n`);
    }
    return code;
  }
  if (args.kind === "version") {
    console.log(VERSION);
    return 0;
  }
  if (args.kind === "update") return update();
  if (args.kind === "aistudio") return runAiStudio(args.folder);
  if (args.kind === "speak_help") {
    console.log(SPEAK_USAGE);
    return 0;
  }
  if (args.kind === "receiver") return runReceiver(args.folder);
  if (args.kind === "speak_dialog") return runSpeak(args);
  if (args.kind === "speak") {
    if (args.text !== undefined) return runSpeak({ ...args, text: args.text });
    // Asking needs a person: an agent's or a script's input would only hang here.
    if (process.stdin.isTTY && process.stdout.isTTY) return runSpeakSession(args);
    console.error(`Tell me what to say.\n\n${SPEAK_USAGE}`);
    return 1;
  }

  const port = args.kind === "run_on_port" ? args.port : DEFAULT_PORT;
  let picked: ReturnType<typeof pickTunnel>;
  try {
    // A Snowgate on another port never reads or saves the tunnel of the usual
    // one, so the next start without flags still gets the usual tunnel.
    picked = args.kind === "run_on_port" ? { pick: { choice: args.tunnel, from: "flag", save: undefined }, saved: undefined } : pickTunnel(args.tunnel, CONFIG_PATH);
  } catch (err) {
    console.error(`Snowgate cannot start yet:\n\n✗ ${(err as Error).message}\n`);
    return 1;
  }
  const { pick, saved } = picked;
  if (pick.from === "saved" && saved) console.log(savedTunnelLine(saved));

  const folderInput = path.resolve(args.folder);
  const shell = findShell(process.platform, locateGit());
  const problems = await preflight(folderInput, port, pick.choice, shell);
  if (problems.length > 0) {
    console.error("Snowgate cannot start yet:\n");
    for (const p of problems) console.error(`✗ ${p.what}\n  Fix: ${p.fix}\n`);
    return 1;
  }
  // The native real path: on Windows it expands short names such as RUNNER~1,
  // so it matches the real paths the tools compare against.
  const folder = fs.realpathSync.native(folderInput);
  // Before the rename, approvals lived in ~/.supergateway-gemini; moving them keeps Gemini connected.
  const oldState = path.join(os.homedir(), ".supergateway-gemini", "state.json");
  if (!fs.existsSync(STATE_PATH) && fs.existsSync(oldState)) {
    console.log(`Gemini's approvals from supergateway-gemini are in ${oldState}. To keep them, stop Snowgate and move that folder to ${path.dirname(STATE_PATH)}.\n`);
  }
  let context: ContextStore;
  try {
    context = ContextStore.load(CONTEXT_DIR, folder);
  } catch (err) {
    console.error(`Snowgate cannot start yet:\n\n✗ ${(err as Error).message}\n`);
    return 1;
  }

  // Everything that started, so a failure or Ctrl+C stops it in reverse order.
  const stops: Array<() => Promise<void> | void> = [];
  const stopAll = async () => {
    for (const stop of stops.reverse()) await stop();
  };

  // A child that exits on its own is a failure at any time, also while the
  // others are still starting. Ctrl+C reaches the children too, so an exit by
  // SIGINT, or one during shutdown, is a normal stop.
  let stopping = false;
  let childFailure: string | undefined;
  let onChildFailure: (() => void) | undefined;
  const watch = (name: string, child: ChildProcess, lastLines: () => string[]) => {
    child.once("exit", (code, signal) => {
      if (stopping || signal === "SIGINT") return;
      const lines = lastLines();
      setTimeout(() => {
        if (stopping) return;
        childFailure = `${name} stopped unexpectedly (exit code ${code ?? signal}).${lines.length > 0 ? `\nIts last messages:\n${lines.join("\n")}` : ""}`;
        onChildFailure?.();
      }, CTRL_C_GRACE_MS);
    });
  };
  const failIfChildDied = () => {
    if (childFailure) throw new Error(childFailure);
  };

  let tunnel: Tunnel;
  const tunnelName = pick.choice.kind === "cloudflare" ? "cloudflared" : "ngrok";
  try {
    console.log("Starting. This takes a few seconds.");
    tunnel = await startTunnel(pick.choice, port);
    stops.push(() => {
      tunnel.child.kill("SIGTERM");
    });
    watch(tunnelName, tunnel.child, () => []);

    const provider = new GeminiOAuthProvider({
      state: StateFile.load(STATE_PATH, tunnel.publicUrl.origin),
      resourceUrl: new URL("/mcp", tunnel.publicUrl),
      now: Date.now,
      onNotice: printNotice,
    });
    const deps = createToolDeps({ folder, shell, context, stops, approvalPlace: "Gemini's card" });
    const app = createApp({
      publicUrl: tunnel.publicUrl,
      provider,
      mcpHandler: createMcpHandler({ deps }),
      log: terminalLog,
    });
    const server = await new Promise<Server>((resolve, reject) => {
      const s = app.listen(port, "127.0.0.1", () => resolve(s));
      s.once("error", reject);
    });
    stops.push(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );
    failIfChildDied();
  } catch (err) {
    stopping = true;
    console.error(`\nSnowgate could not start.\n${(err as Error).message}\n`);
    await stopAll();
    return 1;
  }

  // Saved only now, so a domain that ngrok refused is never kept.
  if (pick.save) saveForNextStart(pick.save);

  return new Promise<number>((resolve) => {
    const shutdown = async (code: number) => {
      if (stopping) return;
      stopping = true;
      await stopAll();
      resolve(code);
    };
    onStopSignal(() => void shutdown(0));
    onChildFailure = () => {
      console.error(`\n${childFailure}`);
      console.error("Start Snowgate again. If this repeats, report it with the messages above.\n");
      void shutdown(1);
    };
    // A child that died during the last moments of start-up.
    if (childFailure) {
      onChildFailure();
      return;
    }
    // Printed only after the Ctrl+C handler exists: a person, or a test, may
    // press Ctrl+C the moment "Snowgate is running" appears.
    printRunning(folder, tunnel.publicUrl, pick.choice.kind === "cloudflare" || pick.choice.domain !== undefined);
  });
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
