// Checks what must be in place before anything starts, and says how to fix
// each gap in plain words. People who run this are often not developers.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { cloudflaredInstallFix } from "../tunnel/cloudflare.ts";
import { ngrokInstallFix } from "../tunnel/ngrok.ts";
import type { TunnelChoice } from "../tunnel/tunnel.ts";
import { cloudflaredInstalled, tunnelExists } from "./setupCloudflare.ts";

export type Problem = { what: string; fix: string };

const NODE_MAJOR = /^v(\d+)\./;
const NGROK_CONFIG_PATH = /configuration file at (.+)$/m;
const AUTHTOKEN_LINE = /^\s*authtoken:\s*\S+/m;

export function checkNode(version: string): Problem | undefined {
  const major = Number(NODE_MAJOR.exec(version)?.[1]);
  if (major >= 20) return undefined;
  return { what: `Node.js ${version} is too old.`, fix: "Install Node.js 20 or later from https://nodejs.org, then start again." };
}

export function checkNgrokInstalled(): Problem | undefined {
  const result = spawnSync("ngrok", ["version"], { encoding: "utf8" });
  if (!result.error) return undefined;
  return { what: "ngrok is not installed.", fix: `${ngrokInstallFix()}, then start again.` };
}

export function checkNgrokAuthtoken(found: { env: string | undefined; configText: string | undefined }): Problem | undefined {
  if (found.env || (found.configText && AUTHTOKEN_LINE.test(found.configText))) return undefined;
  return {
    what: "ngrok has no authtoken, so it cannot open a tunnel.",
    fix: "Run: ngrok config add-authtoken <your token from https://dashboard.ngrok.com/get-started/your-authtoken>",
  };
}

function readNgrokConfig(): string | undefined {
  const check = spawnSync("ngrok", ["config", "check"], { encoding: "utf8" });
  const configPath = NGROK_CONFIG_PATH.exec(`${check.stdout ?? ""}${check.stderr ?? ""}`)?.[1]?.trim();
  if (!configPath || !fs.existsSync(configPath)) return undefined;
  return fs.readFileSync(configPath, "utf8");
}

export async function checkFolder(folder: string): Promise<Problem | undefined> {
  try {
    if ((await fs.promises.stat(folder)).isDirectory()) return undefined;
    return { what: `${folder} is a file, not a folder.`, fix: "Give the folder that contains your files." };
  } catch {
    return { what: `The folder ${folder} does not exist.`, fix: "Check the path, then start again." };
  }
}

export function checkPort(port: number): Promise<Problem | undefined> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () =>
      resolve({ what: `Port ${port} is in use.`, fix: "Stop the other program that uses it, then start again." }),
    );
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(undefined)));
  });
}

export function checkCloudflare(found: { installed: boolean; tunnelExists: boolean }, hostname: string): Problem | undefined {
  if (!found.installed) return { what: "cloudflared is not installed.", fix: cloudflaredInstallFix() };
  if (!found.tunnelExists) {
    return {
      what: "The Cloudflare tunnel for supergateway-gemini is not set up on this computer.",
      fix: `Run: supergateway-gemini setup-cloudflare ${hostname}`,
    };
  }
  return undefined;
}

function tunnelProblems(tunnel: TunnelChoice): Array<Problem | undefined> {
  if (tunnel.kind === "cloudflare") {
    const installed = cloudflaredInstalled();
    return [checkCloudflare({ installed, tunnelExists: installed && tunnelExists() }, tunnel.hostname)];
  }
  const notInstalled = checkNgrokInstalled();
  if (notInstalled) return [notInstalled];
  return [checkNgrokAuthtoken({ env: process.env.NGROK_AUTHTOKEN, configText: readNgrokConfig() })];
}

export async function preflight(folder: string, port: number, tunnel: TunnelChoice): Promise<Problem[]> {
  const problems = [checkNode(process.version), ...tunnelProblems(tunnel), await checkFolder(folder), await checkPort(port)];
  return problems.filter((p): p is Problem => p !== undefined);
}
