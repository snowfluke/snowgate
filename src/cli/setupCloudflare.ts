// supergateway-gemini setup-cloudflare <hostname>: the one-time steps that
// connect a hostname on the person's Cloudflare domain to this computer.
// It changes DNS, so it is a command of its own and never replaces a record.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cloudflaredInstallFix, TUNNEL_NAME } from "../tunnel/cloudflare.ts";
import type { Problem } from "./preflight.ts";

export type SetupStep = "login" | "create" | "route";

const RECORD_EXISTS = /already exists|code: 1003/i;
const CERT_PATH = path.join(os.homedir(), ".cloudflared", "cert.pem");

export function planSetup(found: { loggedIn: boolean; tunnelExists: boolean }): SetupStep[] {
  const steps: SetupStep[] = [];
  if (!found.loggedIn) steps.push("login");
  if (!found.tunnelExists) steps.push("create");
  steps.push("route");
  return steps;
}

export function routeDnsProblem(hostname: string, output: string): Problem | undefined {
  if (RECORD_EXISTS.test(output)) {
    return {
      what: `A DNS record for ${hostname} already exists, so the setup did not change it.`,
      fix: "Pick another hostname, or delete that record in the Cloudflare dashboard, then run the setup again.",
    };
  }
  return { what: `Cloudflare did not route ${hostname}: ${output.trim()}`, fix: "Check the message, then run the setup again." };
}

export function cloudflaredInstalled(): boolean {
  return !spawnSync("cloudflared", ["--version"], { encoding: "utf8" }).error;
}

export function tunnelExists(): boolean {
  const list = spawnSync("cloudflared", ["tunnel", "list", "--name", TUNNEL_NAME, "--output", "json"], { encoding: "utf8" });
  if (list.status !== 0) return false;
  const tunnels = JSON.parse(list.stdout || "[]") as unknown[];
  return tunnels.length > 0;
}

const DESCRIPTIONS: Record<SetupStep, string> = {
  login: "Log in to Cloudflare. Your browser opens: pick the domain for the hostname, then come back here.",
  create: `Create a tunnel named ${TUNNEL_NAME}.`,
  route: "Point the hostname at the tunnel. This adds one DNS record in Cloudflare.",
};

const COMMANDS: Record<SetupStep, (hostname: string) => string[]> = {
  login: () => ["tunnel", "login"],
  create: () => ["tunnel", "create", TUNNEL_NAME],
  route: (hostname) => ["tunnel", "route", "dns", TUNNEL_NAME, hostname],
};

export function runSetup(hostname: string): number {
  if (!cloudflaredInstalled()) {
    console.error(`✗ cloudflared is not installed.\n  Fix: ${cloudflaredInstallFix()}`);
    return 1;
  }
  const loggedIn = fs.existsSync(CERT_PATH);
  const steps = planSetup({ loggedIn, tunnelExists: loggedIn && tunnelExists() });

  for (const [index, step] of steps.entries()) {
    const args = COMMANDS[step](hostname);
    console.log(`\nStep ${index + 1} of ${steps.length}: ${DESCRIPTIONS[step]}`);
    console.log(`  Running: cloudflared ${args.join(" ")}`);
    // login talks to the person in the terminal and the browser; the others
    // are captured so their failure can be explained.
    const result = spawnSync("cloudflared", args, { encoding: "utf8", stdio: step === "login" ? "inherit" : "pipe" });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    if (result.status !== 0) {
      const problem =
        step === "route"
          ? routeDnsProblem(hostname, output)
          : { what: `cloudflared tunnel ${step} failed: ${output.trim() || `exit code ${result.status}`}`, fix: "Check the message, then run the setup again." };
      console.error(`\n✗ ${problem?.what}\n  Fix: ${problem?.fix}`);
      return 1;
    }
  }

  console.log(`\nThe setup is complete. Start supergateway-gemini with:\n  supergateway-gemini <folder> --cloudflare ${hostname}\n`);
  return 0;
}
