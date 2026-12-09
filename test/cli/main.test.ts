// Runs the real CLI with a fake ngrok on PATH, to check what a person sees
// when ngrok fails. Needs port 8000 free, like the CLI itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { processesWith } from "../helpers/processes.ts";

const MAIN = fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url));
const FAKE_NGROK_DIR = fileURLToPath(new URL("../fixtures/fake-ngrok", import.meta.url));
// The fake ngrok is a sh script, and spawn("ngrok") on Windows runs only an
// .exe; the timeout kill also needs Unix process groups.
const UNIX_ONLY = process.platform === "win32" ? "needs a sh script and process groups" : false;

type Run = { code: number | null; output: string; ms: number };

function runCli(mode: "dies" | "refuses" | "stays", timeoutMs: number, whileRunning?: (pid: number) => void): Promise<Run> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-cli-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const started = Date.now();
  const child = spawn(process.execPath, [MAIN, folder], {
    env: {
      ...process.env,
      PATH: `${FAKE_NGROK_DIR}:${process.env.PATH}`,
      NGROK_AUTHTOKEN: "fake",
      HOME: home,
      FAKE_NGROK_MODE: mode,
    },
    stdio: ["ignore", "pipe", "pipe"],
    // Its own process group, so a timeout can kill the CLI and its children;
    // a child left alive would hold the pipes open and hang this test.
    detached: true,
  });
  let output = "";
  child.stdout.on("data", (d) => {
    output += d;
    if (whileRunning && output.includes("is running")) {
      const act = whileRunning;
      whileRunning = undefined;
      act(child.pid!);
    }
  });
  child.stderr.on("data", (d) => (output += d));
  return new Promise((resolve) => {
    const timer = setTimeout(() => process.kill(-child.pid!, "SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output, ms: Date.now() - started });
    });
  });
}

test("ngrok dying while the CLI starts → the CLI says so and exits 1", { skip: UNIX_ONLY }, async () => {
  const { code, output } = await runCli("dies", 15_000);
  assert.equal(code, 1, output);
  assert.match(output, /ngrok stopped unexpectedly/);
});

test("ngrok reporting ERR_NGROK_108 → the CLI exits 1 at once with ngrok's reason", { skip: UNIX_ONLY }, async () => {
  const { code, output, ms } = await runCli("refuses", 15_000);
  assert.equal(code, 1, output);
  assert.match(output, /ERR_NGROK_108/);
  assert.doesNotMatch(output, /internet connection/);
  assert.ok(ms < 8_000, `took ${ms} ms`);
});

// On Windows, Ctrl+C reaches every process in the console, and a child can exit
// (with a code, not a signal) just before the CLI sees the Ctrl+C itself.
test("a tunnel that exits just before Ctrl+C reaches the CLI is a normal stop", { skip: UNIX_ONLY }, async () => {
  const { code, output } = await runCli("stays", 20_000, (pid) => {
    // Only the fake ngrok this test started: its command line names the fixture.
    for (const p of processesWith(path.join(FAKE_NGROK_DIR, "ngrok"))) process.kill(p, "SIGTERM");
    setTimeout(() => process.kill(pid, "SIGINT"), 100);
  });
  assert.equal(code, 0, output);
  assert.doesNotMatch(output, /stopped unexpectedly/);
});
