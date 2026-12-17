// Runs the real CLI with a fake ngrok on PATH, to check what a person sees
// when ngrok fails. Needs ports 8000, 8001 and 8012 free, like the CLI itself.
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

function runCli(
  mode: "dies" | "refuses" | "stays",
  timeoutMs: number,
  whileRunning?: (pid: number) => void,
  opts: { args?: string[]; home?: string } = {},
): Promise<Run> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-cli-"));
  const home = opts.home ?? fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const started = Date.now();
  const child = spawn(process.execPath, [MAIN, folder, ...(opts.args ?? [])], {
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

const stopWhenRunning = (pid: number) => process.kill(pid, "SIGINT");

function savedConfig(home: string): string {
  return path.join(home, ".snowgate", "config.json");
}

test("a run with --domain saves it, and the next run without a flag uses it", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const first = await runCli("stays", 20_000, stopWhenRunning, { home, args: ["--domain", "saved.ngrok-free.app"] });
  assert.equal(first.code, 0, first.output);
  assert.deepEqual(JSON.parse(fs.readFileSync(savedConfig(home), "utf8")), {
    version: 1,
    tunnel: { kind: "ngrok", domain: "saved.ngrok-free.app" },
  });

  const second = await runCli("stays", 20_000, stopWhenRunning, { home });
  assert.equal(second.code, 0, second.output);
  const used = second.output.indexOf("Using the saved domain saved.ngrok-free.app.");
  assert.ok(used >= 0, second.output);
  assert.ok(used < second.output.indexOf("Starting."), second.output);
});

test("a run that fails does not save", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const { code, output } = await runCli("refuses", 15_000, undefined, { home, args: ["--domain", "bad.ngrok-free.app"] });
  assert.equal(code, 1, output);
  assert.equal(fs.existsSync(savedConfig(home)), false);
});

test("a bad config.json stops the start with a fix", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  fs.mkdirSync(path.join(home, ".snowgate"));
  fs.writeFileSync(savedConfig(home), "{");
  const { code, output } = await runCli("stays", 15_000, undefined, { home });
  assert.equal(code, 1, output);
  assert.match(output, /not valid JSON/);
  assert.match(output, /delete it/);
});

test("closing the terminal (SIGHUP) runs the same shutdown as Ctrl+C", { skip: UNIX_ONLY }, async () => {
  // --aistudio starts no tunnel, so only Snowgate's own shutdown runs. Without
  // a SIGHUP handler Node dies by the signal and has no exit code.
  const run = await runCli("stays", 20_000, (pid) => process.kill(pid, "SIGHUP"), { args: ["--aistudio"] });
  assert.equal(run.code, 0, run.output);
  assert.match(run.output, /Snowgate is running for Google AI Studio/);
});

test("--port serves on that port and leaves the saved tunnel alone (issue #20)", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  fs.mkdirSync(path.dirname(savedConfig(home)), { recursive: true });
  const saved = JSON.stringify({ version: 1, tunnel: { kind: "ngrok", domain: "saved.ngrok-free.app" } });
  fs.writeFileSync(savedConfig(home), saved);
  let served: number | undefined;
  const run = await runCli(
    "stays",
    20_000,
    (pid) => {
      void fetch("http://127.0.0.1:8012/.well-known/oauth-authorization-server")
        .then((r) => (served = r.status))
        .finally(() => process.kill(pid, "SIGINT"));
    },
    { home, args: ["--port", "8012"] },
  );
  assert.equal(run.code, 0, run.output);
  assert.equal(served, 200, run.output);
  assert.doesNotMatch(run.output, /saved domain/);
  assert.equal(fs.readFileSync(savedConfig(home), "utf8"), saved);
});
