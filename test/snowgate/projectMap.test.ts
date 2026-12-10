import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { BUDGET_WINDOW_MS, HARD_LIMIT_CHARS, ReadBudget, SOFT_LIMIT_CHARS } from "../../src/snowgate/readBudget.ts";
import { createMcpHandler } from "../../src/snowgate/server.ts";
import { buildProjectMap, extractSymbols } from "../../src/snowgate/tools/projectMap.ts";
import { makeDeps, type TestDeps } from "../helpers/deps.ts";
import { startTestApp, type TestApp } from "../helpers/testApp.ts";
import { connectMcp, textOf, type ToolResult } from "../helpers/mcpClient.ts";

test("extractSymbols finds what each kind of file exports", () => {
  const ts = [
    "export function sum(a, b) {}",
    "export const VERSION = 1;",
    "export default class Store {}",
    "export type Role = string;",
    "export interface Leave {}",
    "export async function load() {}",
    "export { alpha, beta as gamma };",
    "function hidden() {}",
  ].join("\n");
  assert.deepEqual(extractSymbols("src/a.ts", ts), ["sum", "VERSION", "Store", "Role", "Leave", "load", "alpha", "gamma"]);
  assert.deepEqual(extractSymbols("a.py", "def run():\n  def inner(): pass\nclass Job:\n  pass\ndef _private(): pass\n"), ["run", "Job"]);
  assert.deepEqual(extractSymbols("a.go", "func Serve() {}\nfunc (s *Server) Stop() {}\nfunc local() {}\ntype Config struct{}\n"), ["Serve", "Stop", "Config"]);
  assert.deepEqual(extractSymbols("a.rs", "pub fn run() {}\nfn hidden() {}\npub struct Cfg;\n"), ["run", "Cfg"]);
  assert.deepEqual(extractSymbols("README.md", "# Snowgate\n## Install\n### Deep\n"), ["Snowgate", "Install"]);
});

function makeProject(): string {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-map-")));
  fs.mkdirSync(path.join(folder, "src", "data"), { recursive: true });
  fs.writeFileSync(path.join(folder, "src", "data", "types.ts"), "export type Role = string;\nexport interface Leave {}\n");
  fs.writeFileSync(path.join(folder, "src", "main.ts"), "export function main() {}\n");
  fs.writeFileSync(path.join(folder, "dist.js"), "export const built = 1;\n");
  fs.writeFileSync(path.join(folder, ".gitignore"), "dist.js\n");
  execFileSync("git", ["init", "-q"], { cwd: folder });
  return folder;
}

test("buildProjectMap groups files by folder with sizes and exports, and leaves ignored files out", async () => {
  const folder = makeProject();
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-out-")), "secret.ts");
  fs.writeFileSync(outside, "export const TOPSECRET = 1;\n");
  try {
    fs.symlinkSync(outside, path.join(folder, "leak.ts"));
  } catch {
    // Windows without Developer Mode
  }
  const map = await buildProjectMap(folder, folder);
  assert.match(map, /^src\/data\/  \(1 file\)\n  types\.ts  \d+ B  Role, Leave$/m);
  assert.match(map, /^src\/  \(1 file\)\n  main\.ts  \d+ B  main$/m);
  assert.doesNotMatch(map, /dist\.js/);
  assert.doesNotMatch(map, /TOPSECRET|leak\.ts/);
});

test("ReadBudget counts only the last two minutes", () => {
  let clock = 0;
  const b = new ReadBudget(() => clock);
  b.record(SOFT_LIMIT_CHARS);
  assert.equal(b.overSoft(), false);
  b.record(1);
  assert.equal(b.overSoft(), true);
  clock += BUDGET_WINDOW_MS + 1;
  assert.equal(b.used(), 0);
});

let folder: string;
let app: TestApp;
let client: Client;
let t: TestDeps;
before(async () => {
  folder = makeProject();
  t = makeDeps(folder);
  app = await startTestApp({ mcpHandler: createMcpHandler({ deps: t.deps }) });
  client = (await connectMcp(app)).client;
});
after(async () => {
  await client?.close();
  await app?.close();
});
const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<ToolResult>;

test("through MCP: project_map is read-only, and get_context lists the folders", async () => {
  const tools = (await client.listTools()).tools;
  assert.equal(tools.find((x) => x.name === "project_map")?.annotations?.readOnlyHint, true);
  assert.match(textOf(await call("project_map", { path: "src" })), /types\.ts .* Role, Leave/);
  assert.match(textOf(await call("get_context", {})), /## Folders[^\n]*\n\(top level\)  1 file\nsrc\/  2 files/);
  assert.match(tools.find((x) => x.name === "get_context")!.description ?? "", /call project_map first/);
});

test("through MCP: a turn that read a lot gets a note, then outlines instead of files", async () => {
  t.deps.budget.record(SOFT_LIMIT_CHARS);
  const noted = textOf(await call("read_file", { path: "src/main.ts" }));
  assert.match(noted, /^1\texport function main/);
  assert.match(noted, /Answer the user now with what you have, and continue in the next message/);
  t.deps.budget.record(HARD_LIMIT_CHARS);
  const outlined = textOf(await call("read_file", { path: "src/data/types.ts" }));
  assert.match(outlined, /^Snowgate did not return src\/data\/types\.ts/);
  assert.match(outlined, /src\/data\/types\.ts: \d+ B; it exports Role, Leave/);
  assert.doesNotMatch(outlined, /interface Leave \{\}/);
});
