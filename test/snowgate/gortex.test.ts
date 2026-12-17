import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Gortex } from "../../src/snowgate/gortex.ts";
import { createMcpHandler } from "../../src/snowgate/server.ts";
import { makeDeps } from "../helpers/deps.ts";
import { startTestApp } from "../helpers/testApp.ts";
import { connectMcp, textOf, type ToolResult } from "../helpers/mcpClient.ts";

const FAKE = { file: process.execPath, args: [fileURLToPath(new URL("../fixtures/fake-gortex.ts", import.meta.url))] };
const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-gortex-")));
const logFile = path.join(folder, "..", `${path.basename(folder)}.log`);
process.env.FAKE_GORTEX_LOG = logFile;
const recorded = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "");
const stops: Array<() => Promise<void>> = [];
// Each test gets its own list of Snowgates that use the daemon.
const usersDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "sgw-gortex-users-"));
after(async () => {
  for (const stop of stops) await stop();
});

test("a missing gortex command turns Gortex off, and Gemini sees no gortex_ tools", async () => {
  const gortex = new Gortex({ file: "gortex-that-does-not-exist", args: [] }, folder, usersDir());
  assert.deepEqual(await gortex.start(), { kind: "off", reason: "not installed" });
  const app = await startTestApp({ mcpHandler: createMcpHandler({ deps: { ...makeDeps(folder).deps, gortex } }) });
  const { client } = await connectMcp(app);
  stops.push(() => client.close(), () => app.close());
  assert.equal((await client.listTools()).tools.filter((t) => t.name.startsWith("gortex_")).length, 0);
});

test("Gortex tracks the folder, and Gemini gets read-only gortex_ tools with Snowgate's own arguments", async () => {
  fs.rmSync(logFile, { force: true });
  const gortex = new Gortex(FAKE, folder, usersDir());
  assert.equal((await gortex.start()).kind, "ready");
  assert.match(recorded(), /^daemon start$/m);
  assert.equal(recorded().match(/^track /gm)?.length, 2, "a refused first track is tried again");
  assert.match(recorded(), new RegExp(`^track ${folder.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`, "m"));
  const t = makeDeps(folder);
  const app = await startTestApp({ mcpHandler: createMcpHandler({ deps: { ...t.deps, gortex } }) });
  const { client } = await connectMcp(app);
  stops.push(() => client.close(), () => app.close());
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<ToolResult>;

  const tools = (await client.listTools()).tools.filter((x) => x.name.startsWith("gortex_"));
  // get_callers is left out: the stand-in does not mark it read-only.
  assert.deepEqual(tools.map((x) => x.name).sort(), ["gortex_get_symbol_source", "gortex_search_symbols"]);
  for (const tool of tools) assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false });
  assert.deepEqual(Object.keys(tools.find((x) => x.name === "gortex_get_symbol_source")!.inputSchema.properties ?? {}), ["id"]);

  // Arguments Snowgate does not list never reach Gortex; compact and max_bytes are Snowgate's.
  const source = textOf(await call("gortex_get_symbol_source", { id: "src/a.ts::a", allow_secrets: true, workspace: "other" }));
  assert.equal(source, 'get_symbol_source {"id":"src/a.ts::a"}');
  const search = textOf(await call("gortex_search_symbols", { query: "sum", repo: "*" }));
  assert.equal(search, 'search_symbols {"query":"sum","compact":true,"max_bytes":20000}');

  const missing = await call("gortex_get_symbol_source", { id: "missing" });
  assert.equal(missing.isError, true);
  assert.equal(textOf(missing), "symbol not found: missing");
  assert.ok(t.lines.some((l) => l.startsWith("gortex_search_symbols sum")));

  await gortex.stop();
  assert.match(recorded(), /^daemon stop$/m);
});

test("Snowgate leaves a Gortex daemon running when it was running before", async () => {
  fs.rmSync(logFile, { force: true });
  process.env.FAKE_GORTEX_DAEMON = "running";
  try {
    const gortex = new Gortex(FAKE, folder, usersDir());
    assert.equal((await gortex.start()).kind, "ready");
    await gortex.stop();
    assert.doesNotMatch(recorded(), /daemon (start|stop)/);
  } finally {
    delete process.env.FAKE_GORTEX_DAEMON;
  }
});

test("a failed track turns Gortex off with the reason", async () => {
  process.env.FAKE_GORTEX_TRACK = "fail";
  try {
    const gortex = new Gortex(FAKE, folder, usersDir());
    assert.deepEqual(await gortex.start(), { kind: "off", reason: "the folder is not a repository" });
    await gortex.stop();
  } finally {
    delete process.env.FAKE_GORTEX_TRACK;
  }
});

const until = async (seen: () => boolean) => {
  for (let i = 0; i < 100 && !seen(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(seen(), recorded());
};

test("a stop while Gortex checks for its daemon starts no daemon", async () => {
  fs.rmSync(logFile, { force: true });
  process.env.FAKE_GORTEX_STATUS_MS = "800";
  try {
    const gortex = new Gortex(FAKE, folder, usersDir());
    const starting = gortex.start();
    await until(() => recorded().includes("daemon status"));
    await gortex.stop();
    assert.deepEqual(await starting, { kind: "off", reason: "Snowgate stopped" });
    assert.doesNotMatch(recorded(), /daemon start|^track /m);
  } finally {
    delete process.env.FAKE_GORTEX_STATUS_MS;
  }
});

test("a stop while Gortex starts its daemon waits for it, then stops that daemon", async () => {
  fs.rmSync(logFile, { force: true });
  process.env.FAKE_GORTEX_START_MS = "800";
  try {
    const gortex = new Gortex(FAKE, folder, usersDir());
    const starting = gortex.start();
    await until(() => recorded().includes("daemon start begun"));
    await gortex.stop();
    assert.match(recorded(), /^daemon start\ndaemon stop$/m);
    assert.equal((await starting).kind, "off");
    assert.doesNotMatch(recorded(), /^track /m);
  } finally {
    delete process.env.FAKE_GORTEX_START_MS;
  }
});

test("with two Snowgates, the first to stop leaves the daemon to the other, and the last stops it (issue #20)", async () => {
  fs.rmSync(logFile, { force: true });
  const users = usersDir();
  const first = new Gortex(FAKE, folder, users);
  const second = new Gortex(FAKE, folder, users);
  try {
    assert.equal((await first.start()).kind, "ready");
    process.env.FAKE_GORTEX_DAEMON = "running";
    assert.equal((await second.start()).kind, "ready");
    await first.stop();
    assert.doesNotMatch(recorded(), /daemon stop/, "the second Snowgate still uses the daemon");
    await second.stop();
    assert.match(recorded(), /^daemon stop$/m, "a Snowgate started the daemon, so the last one stops it");
  } finally {
    delete process.env.FAKE_GORTEX_DAEMON;
    // After a failed assertion too, so no fake Gortex process keeps the test running.
    await first.stop().catch(() => undefined);
    await second.stop().catch(() => undefined);
  }
});

test("a Snowgate that ended without stopping does not keep the daemon running", async () => {
  fs.rmSync(logFile, { force: true });
  const users = usersDir();
  // An entry of a process that is gone, as a crash or a closed window leaves it.
  fs.mkdirSync(path.join(users, "users"), { recursive: true });
  fs.writeFileSync(path.join(users, "users", "999999999-gone"), "");
  const gortex = new Gortex(FAKE, folder, users);
  assert.equal((await gortex.start()).kind, "ready");
  await gortex.stop();
  assert.match(recorded(), /^daemon stop$/m);
});

test("a mark left by a Snowgate that crashed never makes Snowgate stop a daemon the person started", async () => {
  fs.rmSync(logFile, { force: true });
  const users = usersDir();
  // The Snowgate that started a daemon was killed: its mark stayed. The person later started their own daemon.
  fs.writeFileSync(path.join(users, "daemon-started-by-snowgate"), "");
  process.env.FAKE_GORTEX_DAEMON = "running";
  const gortex = new Gortex(FAKE, folder, users);
  try {
    assert.equal((await gortex.start()).kind, "ready");
    await gortex.stop();
    assert.doesNotMatch(recorded(), /daemon stop/);
  } finally {
    delete process.env.FAKE_GORTEX_DAEMON;
    await gortex.stop().catch(() => undefined);
  }
});
