#!/usr/bin/env node
// The supergateway-gemini command. It starts, in order: ngrok (the public
// URL), supergateway (the folder's tools), and the local server that does
// OAuth and forwards /mcp. Ctrl+C stops all of them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import type { Server } from "node:http";
import { createApp } from "../app.ts";
import { startGateway, type Gateway } from "../gateway/supergateway.ts";
import { GeminiOAuthProvider } from "../oauth/provider.ts";
import { StateFile } from "../oauth/stateFile.ts";
import type { ApprovalNotice } from "../oauth/approvals.ts";
import { createMcpProxy } from "../proxy/mcpProxy.ts";
import { startNgrok } from "../tunnel/ngrok.ts";
import { parseCliArgs, USAGE } from "./args.ts";
import { preflight } from "./preflight.ts";

const PORT = 8000;
const STATE_PATH = path.join(os.homedir(), ".supergateway-gemini", "state.json");
const CODE_HALVES = /^(\d{4})(\d{4})$/;

function printNotice(n: ApprovalNotice): void {
  const time = n.createdAt.toTimeString().slice(0, 8);
  const code = n.code.replace(CODE_HALVES, "$1 $2");
  console.log(`\n[${time}] Gemini (${n.redirectHost}) asks to connect.`);
  console.log(`  Approval code: ${code}`);
  console.log("  Type it only on the page that opened right after you clicked Next in Gemini.\n");
}

function printRunning(folder: string, publicUrl: URL, hasDomain: boolean): void {
  console.log(`
supergateway-gemini is running.
Folder: ${folder}

Paste this URL into Gemini Developer Mode, under Create new, as the MCP Server URL:
  ${new URL("/mcp", publicUrl).href}
Leave Client ID and Client secret empty.
`);
  if (!hasDomain) {
    console.log(
      "This URL changes each time you start, so claim a free static domain at https://dashboard.ngrok.com/domains and pass it with --domain.\n",
    );
  }
  console.log("Press Ctrl+C to stop. Gemini then loses access until you start again.\n");
}

async function main(argv: string[]): Promise<number> {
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

  const folderInput = path.resolve(args.folder);
  const problems = await preflight(folderInput, PORT);
  if (problems.length > 0) {
    console.error("supergateway-gemini cannot start yet:\n");
    for (const p of problems) console.error(`✗ ${p.what}\n  Fix: ${p.fix}\n`);
    return 1;
  }
  const folder = fs.realpathSync(folderInput);

  // Everything that started, so a failure or Ctrl+C stops it in reverse order.
  const stops: Array<() => Promise<void> | void> = [];
  const stopAll = async () => {
    for (const stop of stops.reverse()) await stop();
  };

  let tunnel: { publicUrl: URL; child: ChildProcess };
  let gateway: Gateway;
  try {
    console.log("Starting. This takes a few seconds.");
    tunnel = await startNgrok({ port: PORT, ...(args.domain ? { domain: args.domain } : {}) });
    stops.push(() => {
      tunnel.child.kill("SIGTERM");
    });
    gateway = await startGateway({ folder });
    stops.push(() => gateway.stop());

    const provider = new GeminiOAuthProvider({
      state: StateFile.load(STATE_PATH, tunnel.publicUrl.origin),
      resourceUrl: new URL("/mcp", tunnel.publicUrl),
      now: Date.now,
      onNotice: printNotice,
    });
    const app = createApp({
      publicUrl: tunnel.publicUrl,
      provider,
      mcpHandler: createMcpProxy({ upstream: gateway.mcpUrl, apiKey: gateway.apiKey }),
      log: (line) => console.log(`  ${new Date().toTimeString().slice(0, 8)} ${line}`),
    });
    const server = await new Promise<Server>((resolve, reject) => {
      const s = app.listen(PORT, "127.0.0.1", () => resolve(s));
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
    console.error(`\nsupergateway-gemini could not start.\n${(err as Error).message}\n`);
    await stopAll();
    return 1;
  }

  printRunning(folder, tunnel.publicUrl, args.domain !== undefined);

  return new Promise<number>((resolve) => {
    let stopping = false;
    const shutdown = async (code: number) => {
      if (stopping) return;
      stopping = true;
      await stopAll();
      resolve(code);
    };
    process.once("SIGINT", () => {
      console.log("\nStopping.");
      void shutdown(0);
    });
    process.once("SIGTERM", () => void shutdown(0));

    // Ctrl+C reaches the children too, so an exit by SIGINT is a normal stop.
    const watch = (name: string, child: ChildProcess, lastLines: () => string[]) => {
      child.once("exit", (code, signal) => {
        if (stopping || signal === "SIGINT") return void shutdown(0);
        console.error(`\n${name} stopped unexpectedly (exit code ${code ?? signal}).`);
        const lines = lastLines();
        if (lines.length > 0) console.error(`Its last messages:\n${lines.join("\n")}`);
        console.error("Start supergateway-gemini again. If this repeats, report it with the messages above.\n");
        void shutdown(1);
      });
    };
    watch("ngrok", tunnel.child, () => []);
    watch("supergateway", gateway.child, () => gateway.recentOutput());
  });
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
