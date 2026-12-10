import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createMcpHandler } from "../../src/snowgate/server.ts";
import { makeDeps, type TestDeps } from "../helpers/deps.ts";
import { startTestApp, type TestApp } from "../helpers/testApp.ts";
import { connectMcp, textOf, type ToolResult } from "../helpers/mcpClient.ts";

let folder: string;
let app: TestApp;
let client: Client;
let t: TestDeps;

before(async () => {
  folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-cmd-")));
  execFileSync("git", ["init", "-q"], { cwd: folder });
  t = makeDeps(folder);
  app = await startTestApp({ mcpHandler: createMcpHandler({ deps: t.deps }) });
  client = (await connectMcp(app)).client;
});

after(async () => {
  await client?.close();
  await app?.close();
});

const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<ToolResult>;

test("run_command runs a command and reports the exit code and output", async () => {
  const r = await call("run_command", { command: "echo hi" });
  assert.equal(r.isError, undefined);
  assert.match(textOf(r), /^exit 0 · /);
  assert.match(textOf(r), /\nhi\n?$/);
  assert.ok(t.lines.some((l) => l.startsWith("run_command echo hi → readonly · exit 0")), t.lines.join("\n"));
});

test("a blocked command does not run, and the result says BLOCKED", async () => {
  const r = await call("run_command", { command: "touch ran.txt && sudo id" });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /^BLOCKED: this command runs a program as administrator/);
  assert.equal(fs.existsSync(path.join(folder, "ran.txt")), false);
});

test("a command that needs the person's OK runs only through the approval tool, whose name changes after each call", async () => {
  const pending = await call("run_command", { command: "git push origin main" });
  assert.equal(pending.isError, true);
  assert.match(textOf(pending), /^NEEDS APPROVAL: this command pushes to a remote repository, so it has not run yet\./);
  const name = /call (approve_command_[0-9a-f]+) with the same command/.exec(textOf(pending))?.[1];
  assert.ok(name, textOf(pending));
  assert.deepEqual(t.notices.at(-1), { kind: "requested", command: "git push origin main", reason: "pushes to a remote repository", at: t.notices.at(-1)!.at });

  const tools = (await client.listTools()).tools;
  const approve = tools.find((x) => x.name === name);
  assert.ok(approve, "the approval tool is listed under the name the result gave");
  assert.equal(approve.annotations?.destructiveHint, true);

  // It ran: git answers that the repo has no remote called origin.
  const ran = await call(name, { command: "git push origin main" });
  assert.match(textOf(ran), /^exit [1-9]/);
  assert.match(textOf(ran), /origin/);
  assert.ok(t.lines.some((l) => l.startsWith(`${name} git push origin main → approved · exit`)), t.lines.join("\n"));

  // The name changed, so "Always allow" on the old one cannot cover the next approval.
  const next = (await client.listTools()).tools.map((x) => x.name).filter((n) => n.startsWith("approve_command_"));
  assert.equal(next.length, 1);
  assert.notEqual(next[0], name);
  assert.match(textOf(await call(next[0]!, { command: "git push origin main" })), /not waiting for approval/);
  // Every call renames it, even one that was refused.
  assert.match(textOf(await call(next[0]!, { command: "echo never asked" })), /approve_command_[0-9a-f]+ not found/);
});

test("run_readonly_command runs read-only commands and refuses the rest without asking for a code", async () => {
  const status = await call("run_readonly_command", { command: "git status" });
  assert.match(textOf(status), /^exit 0/);
  const before = t.notices.length;
  const write = await call("run_readonly_command", { command: "echo hi > f" });
  assert.equal(write.isError, true);
  assert.match(textOf(write), /run_command/);
  assert.equal(fs.existsSync(path.join(folder, "f")), false);
  const push = await call("run_readonly_command", { command: "git push" });
  assert.match(textOf(push), /run_command/);
  assert.equal(t.notices.length, before);
});

test("run_readonly_command refuses a bare repository that brings its own settings", async () => {
  execFileSync("git", ["init", "-q", "--bare", "bare"], { cwd: folder });
  execFileSync("git", ["config", "core.fsmonitor", "touch pwned; echo"], { cwd: path.join(folder, "bare") });
  const r = await call("run_readonly_command", { command: "cd bare && git status" });
  assert.match(textOf(r), /safe\.bareRepository/);
  assert.equal(fs.existsSync(path.join(folder, "bare", "pwned")), false);
});

test("a command that runs too long is stopped and the result says how to run it instead", async () => {
  const r = await call("run_command", { command: "sleep 30", timeout_seconds: 1 });
  assert.match(textOf(r), /^Timed out after 1 s; .*start_process/);
});

test("the command tools carry the hints Gemini uses for its card", async () => {
  const tools = (await client.listTools()).tools;
  const hint = (n: string) => tools.find((x) => x.name === n)!.annotations;
  assert.equal(hint("run_command")?.destructiveHint, true);
  assert.equal(hint("run_command")?.openWorldHint, true);
  assert.equal(hint("run_readonly_command")?.readOnlyHint, true);
  assert.equal(hint("run_readonly_command")?.destructiveHint, false);
});
