// Runs supergateway as a child process. supergateway runs the official
// filesystem MCP server on the chosen folder and serves it over Streamable
// HTTP on 127.0.0.1, locked with a random key that never leaves this machine.
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

export type Gateway = {
  mcpUrl: URL;
  apiKey: string;
  child: ChildProcess;
  // The last lines supergateway printed, to explain a crash in plain words.
  recentOutput(): string[];
  stop(): Promise<void>;
};

const READY_TIMEOUT_MS = 15_000;
// Gemini opens a new MCP session for each chat turn and never closes one, and
// each session runs its own filesystem server (about 50 MB). A session ends
// after this much idle time, and its server stops with it.
export const SESSION_IDLE_MS = 5 * 60_000;
const STOP_TIMEOUT_MS = 3_000;
const RECENT_LINES = 20;
const DOLLAR = /\$/g;
const LINE_BREAK = /\r?\n/;

// supergateway expands ${VAR} in config values, and `$$` is a literal `$`.
export function escapeConfigValue(value: string): string {
  return value.replace(DOLLAR, "$$$$");
}

function binOf(pkg: string): string {
  const require = createRequire(import.meta.url);
  const manifestPath = require.resolve(`${pkg}/package.json`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { bin: Record<string, string> };
  const bin = Object.values(manifest.bin)[0];
  if (!bin) throw new Error(`${pkg} has no bin entry`);
  return path.join(path.dirname(manifestPath), bin);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

export async function startGateway(opts: { folder: string; sessionIdleMs?: number }): Promise<Gateway> {
  const port = await freePort();
  const apiKey = crypto.randomBytes(32).toString("hex");
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "supergateway-gemini-"));
  const configPath = path.join(configDir, "servers.json");
  const config = {
    host: "127.0.0.1",
    port,
    healthEndpoint: "/healthz",
    mcpServers: {
      files: {
        // command + args runs the server without a shell, so a folder name
        // with spaces or quotes reaches it as one argument.
        command: escapeConfigValue(process.execPath),
        args: [binOf("@modelcontextprotocol/server-filesystem"), "--confine-roots", opts.folder].map(escapeConfigValue),
        outputTransport: "streamableHttp",
        // Gemini speaks the 2025-11-25 session protocol; stateful mode keeps one
        // filesystem server per session instead of one per request.
        stateful: true,
        sessionTimeout: opts.sessionIdleMs ?? SESSION_IDLE_MS,
        // At "/", supergateway serves the endpoint at /mcp.
        path: "/",
      },
    },
  };
  fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });

  const child = spawn(process.execPath, [binOf("supergateway"), "--config", configPath], {
    env: { ...process.env, SUPERGATEWAY_API_KEY: apiKey },
    // stdin stays open: supergateway treats a closed stdin as a reason to stop.
    stdio: ["pipe", "pipe", "pipe"],
  });

  const recent: string[] = [];
  const remember = (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split(LINE_BREAK)) {
      if (line.trim() === "") continue;
      recent.push(line);
      if (recent.length > RECENT_LINES) recent.shift();
    }
  };
  child.stdout.on("data", remember);
  child.stderr.on("data", remember);

  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
      await exited;
      clearTimeout(timer);
    }
    fs.rmSync(configDir, { recursive: true, force: true });
  };

  try {
    await waitUntilHealthy(port, child, recent);
  } catch (err) {
    await stop();
    throw err;
  }

  return {
    mcpUrl: new URL(`http://127.0.0.1:${port}/mcp`),
    apiKey,
    child,
    recentOutput: () => [...recent],
    stop,
  };
}

async function waitUntilHealthy(port: number, child: ChildProcess, recent: string[]): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`supergateway stopped while starting:\n${recent.join("\n")}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (res.ok) return;
    } catch {
      // Not listening yet; try again below.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`supergateway did not start within ${READY_TIMEOUT_MS / 1000} seconds:\n${recent.join("\n")}`);
}
