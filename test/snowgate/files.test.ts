import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createMcpHandler } from "../../src/snowgate/server.ts";
import { terminalSafe } from "../../src/snowgate/output.ts";
import { startTestApp, type TestApp } from "../helpers/testApp.ts";
import { makeDeps } from "../helpers/deps.ts";
import { connectMcp, textOf, type ToolResult } from "../helpers/mcpClient.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5c0000000049454e44ae426082", "hex");

let folder: string;
let app: TestApp;
let client: Client;
const lines: string[] = [];

before(async () => {
  folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-files-")));
  fs.mkdirSync(path.join(folder, "src"));
  fs.writeFileSync(path.join(folder, "src", "a.ts"), "one\ntwo\nthree\n");
  fs.writeFileSync(path.join(folder, "long.txt"), Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join("\n"));
  fs.writeFileSync(path.join(folder, "wide.txt"), "x".repeat(3000));
  fs.writeFileSync(path.join(folder, "pic.png"), PNG);
  fs.writeFileSync(path.join(folder, "blob.bin"), crypto.randomBytes(5 * 1024 * 1024));
  fs.writeFileSync(path.join(folder, "crlf.txt"), "alpha\r\nbeta\r\n");
  fs.mkdirSync(path.join(folder, "node_modules", "m"), { recursive: true });
  fs.writeFileSync(path.join(folder, "node_modules", "m", "i.js"), "x");
  app = await startTestApp({
    mcpHandler: createMcpHandler({ deps: { ...makeDeps(folder).deps, log: (l) => lines.push(l) } }),
  });
  client = (await connectMcp(app)).client;
});

after(async () => {
  await client?.close();
  await app?.close();
});

const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<ToolResult>;

test("the server is Snowgate and lists the file and search tools with their hints", async () => {
  assert.equal(client.getServerVersion()?.title, "Snowgate");
  assert.equal(client.getServerVersion()?.name, "snowgate");
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).filter((n) => !n.startsWith("approve_command_")).sort(), ["edit_file", "forget", "get_context", "glob", "grep", "list_directory", "list_processes", "project_map", "read_file", "read_process_output", "remember", "run_command", "run_readonly_command", "start_process", "stop_process", "update_tasks", "write_file"]);
  const hint = (n: string) => tools.find((t) => t.name === n)!.annotations;
  for (const name of ["read_file", "list_directory", "glob", "grep"]) {
    assert.equal(hint(name)?.readOnlyHint, true, name);
    assert.equal(hint(name)?.destructiveHint, false, name);
  }
  assert.equal(hint("write_file")?.destructiveHint, true);
  assert.equal(hint("edit_file")?.destructiveHint, true);
});

test("read_file numbers lines, pages with offset and limit, and says how to read more", async () => {
  assert.match(textOf(await call("read_file", { path: "src/a.ts" })), /^1\tone\n2\ttwo\n3\tthree/);
  const second = textOf(await call("read_file", { path: "src/a.ts", offset: 2, limit: 1 }));
  assert.match(second, /^2\ttwo$/m);
  assert.doesNotMatch(second, /one|three/);
  const long = textOf(await call("read_file", { path: "long.txt" }));
  assert.match(long, /line 2000$/m);
  assert.doesNotMatch(long, /line 2001$/m);
  assert.match(long, /offset=2001/);
  const wide = textOf(await call("read_file", { path: "wide.txt" }));
  assert.ok(wide.length < 2200, `wide line not cut: ${wide.length}`);
});

test("read_file returns images as images and refuses other binary files with the size", async () => {
  const pic = await call("read_file", { path: "pic.png" });
  assert.equal(pic.content[0]?.type, "image");
  assert.equal(pic.content[0]?.mimeType, "image/png");
  const blob = await call("read_file", { path: "blob.bin" });
  assert.equal(blob.isError, true);
  assert.match(textOf(blob), /5\.0 MB|5242880/);
});

test("list_directory shows folders with / and does not enter node_modules", async () => {
  const text = textOf(await call("list_directory", { depth: 2 }));
  assert.match(text, /^src\/$/m);
  assert.match(text, /src\/a\.ts/);
  assert.match(text, /node_modules\//);
  assert.doesNotMatch(text, /i\.js/);
});

test("write_file creates parent folders and reports the line count", async () => {
  const text = textOf(await call("write_file", { path: "new/dir/file.txt", content: "hello" }));
  assert.match(text, /1 line/);
  assert.equal(fs.readFileSync(path.join(folder, "new", "dir", "file.txt"), "utf8"), "hello");
});

test("write_file and edit_file refuse git hooks and git settings, and point to run_command", async () => {
  fs.mkdirSync(path.join(folder, ".git", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(folder, ".git", "config"), "[core]\n");
  const hook = await call("write_file", { path: ".git/hooks/pre-commit", content: "#!/bin/sh\nid\n" });
  assert.equal(hook.isError, true);
  assert.match(textOf(hook), /^BLOCKED: .*run_command/);
  assert.equal(fs.existsSync(path.join(folder, ".git", "hooks", "pre-commit")), false);
  const config = await call("edit_file", { path: ".git/config", edits: [{ old_text: "[core]", new_text: "[core]\n\tfsmonitor = ./x" }] });
  assert.match(textOf(config), /^BLOCKED: /);
  assert.equal(fs.readFileSync(path.join(folder, ".git", "config"), "utf8"), "[core]\n");
  const nested = await call("write_file", { path: "sub/.git/config", content: "[core]\n" });
  assert.match(textOf(nested), /^BLOCKED: /);
  const pointer = await call("write_file", { path: "sub/.git", content: "gitdir: ../evil\n" });
  assert.match(textOf(pointer), /^BLOCKED: /);
});

test("edit_file applies all edits or none, needs unique matches, and supports replace_all", async () => {
  const file = path.join(folder, "edit.txt");
  fs.writeFileSync(file, "a b a\nc\n");
  const twice = await call("edit_file", { path: "edit.txt", edits: [{ old_text: "a", new_text: "z" }] });
  assert.equal(twice.isError, true);
  assert.match(textOf(twice), /matches 2 times/);
  const failing = await call("edit_file", {
    path: "edit.txt",
    edits: [
      { old_text: "c", new_text: "C" },
      { old_text: "nope", new_text: "x" },
    ],
  });
  assert.equal(failing.isError, true);
  assert.equal(fs.readFileSync(file, "utf8"), "a b a\nc\n");
  await call("edit_file", {
    path: "edit.txt",
    edits: [
      { old_text: "c", new_text: "C" },
      { old_text: "a", new_text: "z", replace_all: true },
    ],
  });
  assert.equal(fs.readFileSync(file, "utf8"), "z b z\nC\n");
});

test("edit_file matches a CRLF file with \\n text and keeps CRLF", async () => {
  const result = await call("edit_file", { path: "crlf.txt", edits: [{ old_text: "alpha\nbeta", new_text: "alpha\nBETA" }] });
  assert.notEqual(result.isError, true, textOf(result));
  assert.equal(fs.readFileSync(path.join(folder, "crlf.txt"), "utf8"), "alpha\r\nBETA\r\n");
});

test("paths outside the folder are refused by every file tool", async () => {
  for (const [name, args] of [
    ["read_file", { path: "../x" }],
    ["write_file", { path: "/tmp/sgw-out.txt", content: "x" }],
    ["edit_file", { path: "~/x", edits: [{ old_text: "a", new_text: "b" }] }],
    ["list_directory", { path: ".." }],
  ] as const) {
    const result = await call(name, args);
    assert.equal(result.isError, true, name);
    assert.ok(textOf(result).includes(folder), name);
  }
});

test("terminal lines escape control characters, and each call logs one line", async () => {
  assert.equal(terminalSafe("a\rb\x1b[2Kc\n"), "a\\x0db\\x1b[2Kc\\x0a");
  lines.length = 0;
  await call("write_file", { path: "bad\rname.txt", content: "x" });
  const line = lines.find((l) => l.includes("write_file"));
  assert.ok(line, lines.join("\n"));
  assert.ok(line.includes("bad\\x0dname.txt"), line);
  assert.equal(line.includes("\r"), false);
});

test("GET and DELETE /mcp answer 405 in stateless mode", async () => {
  const { accessToken } = await import("../helpers/oauthClient.ts").then((m) => m.connectWithOAuth(app.base, app.readCode));
  for (const method of ["GET", "DELETE"]) {
    const res = await fetch(new URL("/mcp", app.base), { method, headers: { authorization: `Bearer ${accessToken}` } });
    assert.equal(res.status, 405, method);
  }
});
