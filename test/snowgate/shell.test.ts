import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { findShell, locateGit, runShell, OUTPUT_MAX_CHARS } from "../../src/snowgate/shell.ts";
import { processesWith } from "../helpers/processes.ts";

const shell = findShell(process.platform, locateGit());
const bash = shell.kind === "bash" ? shell.path : "";
const run = (command: string, timeoutMs = 10_000) => runShell({ bash, command, cwd: os.tmpdir(), env: process.env, timeoutMs });

test("runs bash and returns the exit code and output", async () => {
  const hi = await run("echo hi");
  assert.equal(hi.exitCode, 0);
  assert.equal(hi.output.trim(), "hi");
  assert.equal((await run("exit 3")).exitCode, 3);
});

test("stdin is closed, so a command that reads input does not hang", async () => {
  const r = await run('read x; echo "[$x]"');
  assert.equal(r.output.trim(), "[]");
});

test("a timeout stops the command and every child it started", async () => {
  const marker = "sleep 107";
  const r = await run(`${marker} & wait`, 1000);
  assert.equal(r.timedOut, true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(processesWith(marker), []);
});

test("a process left in the background is stopped instead of holding the call open", async () => {
  const marker = "sleep 108";
  const r = await run(`${marker} &`, 10_000);
  assert.equal(r.timedOut, false);
  assert.ok(r.durationMs < 5000, `${r.durationMs} ms`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(processesWith(marker), []);
});

test("one huge line of multi-byte text comes back cut, with whole characters", async () => {
  const r = await run("yes 😀 | head -n 500000 | tr -d '\\n'");
  assert.ok(r.output.length <= OUTPUT_MAX_CHARS + 200, `${r.output.length}`);
  assert.match(r.output, /characters cut/);
  assert.equal(Buffer.from(r.output, "utf8").toString("utf8"), r.output);
  assert.doesNotMatch(r.output, /\uFFFD|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
});

test("colors are removed from the output", async () => {
  const r = await run("printf '\\033[31mred\\033[0m\\n'");
  assert.equal(r.output.trim(), "red");
});

test("on Windows the shell is Git Bash next to git.exe, never WSL", () => {
  assert.deepEqual(findShell("win32", "C:\\Program Files\\Git\\cmd\\git.exe"), { kind: "bash", path: "C:\\Program Files\\Git\\bin\\bash.exe" });
  assert.deepEqual(findShell("win32", "C:\\Program Files\\Git\\mingw64\\bin\\git.exe"), { kind: "bash", path: "C:\\Program Files\\Git\\bin\\bash.exe" });
  assert.deepEqual(findShell("win32", undefined), { kind: "missing", fix: "Run: winget install Git.Git" });
  assert.deepEqual(findShell("darwin", undefined), { kind: "bash", path: "/bin/bash" });
});
