import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { commandEnv } from "../../src/snowgate/env.ts";
import { ProcessManager, PROCESS_BUFFER_CHARS, READ_MAX_CHARS } from "../../src/snowgate/processes.ts";
import { createMcpHandler } from "../../src/snowgate/server.ts";
import { findShell, locateGit } from "../../src/snowgate/shell.ts";
import { makeDeps } from "../helpers/deps.ts";
import { processesWith } from "../helpers/processes.ts";
import { startTestApp, type TestApp } from "../helpers/testApp.ts";
import { connectMcp, textOf, type ToolResult } from "../helpers/mcpClient.ts";

const shell = findShell(process.platform, locateGit());
const bash = shell.kind === "bash" ? shell.path : "";
const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-proc-")));
const env = commandEnv(process.env, { confirmed: false });
const managers: ProcessManager[] = [];
const manager = () => {
  const m = new ProcessManager({ bash, folder, now: Date.now });
  managers.push(m);
  return m;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const tick = (marker: string) => `node -e "setInterval(()=>console.log('tick'),100)" ${marker}`;

after(async () => {
  for (const m of managers) await m.stopAll();
});

test("read returns the output, and since returns only newer output", async () => {
  const m = manager();
  const started = m.start(tick("p-read"), "ticker", env);
  assert.equal(started.kind, "started");
  if (started.kind !== "started") return;
  await wait(800);
  const first = m.read(started.info.id, undefined)!;
  assert.match(first.output, /tick/);
  assert.equal(first.info.status, "running");
  await wait(400);
  const second = m.read(started.info.id, first.next)!;
  assert.match(second.output, /tick/);
  assert.ok(second.output.length < first.output.length + 200);
  assert.ok(second.next > first.next);
});

test("stop ends the process and everything it started", async () => {
  const m = manager();
  const marker = "sleep 109";
  const started = m.start(`${marker} & ${marker}`, undefined, env);
  if (started.kind !== "started") return assert.fail("not started");
  await wait(300);
  const info = await m.stop(started.info.id);
  assert.equal(info?.status, "stopped");
  await wait(300);
  assert.deepEqual(processesWith(marker), []);
});

test("stop ends a server that npm started, with npm and the shell between", async () => {
  const marker = "sgw-npm-hold-marker";
  const project = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-npm-")));
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "hold", scripts: { hold: `node -e "setInterval(()=>{},1000)" ${marker}` } }));
  const m = new ProcessManager({ bash, folder: project, now: Date.now });
  managers.push(m);
  const started = m.start("npm run hold", undefined, env);
  if (started.kind !== "started") return assert.fail("not started");
  await wait(4000);
  assert.ok(processesWith(marker).length > 0, "the server did not start");
  await m.stop(started.info.id);
  await wait(1000);
  assert.deepEqual(processesWith(marker), []);
});

test("a 6th process while 5 run is refused", async () => {
  const m = manager();
  for (let i = 0; i < 5; i++) assert.equal(m.start(`sleep 110 #${i}`, undefined, env).kind, "started");
  assert.equal(m.start("sleep 110 #6", undefined, env).kind, "limit");
  await m.stopAll();
  assert.ok(m.list().every((p) => p.status === "killed"));
  assert.equal(m.start("sleep 110 #7", undefined, env).kind, "started");
});

test("a process that ends by itself is exited, with its exit code", async () => {
  const m = manager();
  const started = m.start("echo done; exit 4", undefined, env);
  if (started.kind !== "started") return assert.fail("not started");
  await wait(500);
  const r = m.read(started.info.id, undefined)!;
  assert.equal(r.info.status, "exited");
  assert.equal(r.info.exitCode, 4);
  assert.match(r.output, /done/);
});

test("only the newest 200 KB of output is kept", async () => {
  const m = manager();
  const started = m.start("head -c 300000 /dev/zero | tr '\\0' a; echo END", undefined, env);
  if (started.kind !== "started") return assert.fail("not started");
  await wait(1500);
  const r = m.read(started.info.id, 0)!;
  // 300,000 characters and END; Windows may add a line from Git Bash.
  assert.ok(r.next >= 300_004, `${r.next}`);
  assert.equal(r.output.length, READ_MAX_CHARS);
  assert.equal(r.skipped, r.next - r.output.length);
  assert.match(r.output, /END\n$/);
  assert.ok(r.next - PROCESS_BUFFER_CHARS > 0);
});

let app: TestApp;
let client: Client;
before(async () => {
  const t = makeDeps(folder);
  managers.push(t.deps.processes);
  app = await startTestApp({ mcpHandler: createMcpHandler({ deps: t.deps }) });
  client = (await connectMcp(app)).client;
});
after(async () => {
  await client?.close();
  await app?.close();
});

const call = (c: Client, name: string, args: Record<string, unknown>) => c.callTool({ name, arguments: args }) as Promise<ToolResult>;

test("through MCP: start_process passes the guard, and a process outlives the request that started it", async () => {
  const blocked = await call(client, "start_process", { command: "sudo x" });
  assert.match(textOf(blocked), /^BLOCKED: /);

  const started = await call(client, "start_process", { command: tick("p-mcp"), name: "ticker" });
  assert.match(textOf(started), /^p\d+ \(ticker\): running/);
  assert.match(textOf(started), /tick/);

  // Gemini opens a new MCP session each turn: a second client is the next turn.
  const next = (await connectMcp(app)).client;
  const listed = await call(next, "list_processes", {});
  assert.match(textOf(listed), /\(ticker\): running/);
  const id = /^(p\d+)/.exec(textOf(started))![1]!;
  const read = await call(next, "read_process_output", { id, since: 0 });
  assert.match(textOf(read), /next since=\d+/);
  const stopped = await call(next, "stop_process", { id });
  assert.match(textOf(stopped), /stopped/);
  assert.match(textOf(await call(next, "read_process_output", { id: "p999" })), /no process p999/);
  await next.close();
});

test("through MCP: a process that needs approval starts through the approval tool, with its name", async () => {
  const pending = await call(client, "start_process", { command: "ls ..", name: "parent-listing" });
  assert.match(textOf(pending), /^NEEDS APPROVAL: this command uses a path outside the shared folder/);
  const tool = /call (approve_command_[0-9a-f]+)/.exec(textOf(pending))![1]!;
  const started = await call(client, tool, { command: "ls .." });
  assert.match(textOf(started), /^p\d+ \(parent-listing\): /);
  assert.match(textOf(started), /read_process_output id=p\d+/);
});
