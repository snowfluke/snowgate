import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createAiStudioApp, createSpeechApp } from "../../src/aistudio/app.ts";
import { loadOrCreateKey } from "../../src/aistudio/key.ts";
import { makeDeps, type TestDeps } from "../helpers/deps.ts";
import { wavOf } from "../helpers/wav.ts";

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
let folder: string;
let server: http.Server;
let port: number;
let key: string;
let t: TestDeps;
const logs: string[] = [];

before(async () => {
  folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-ais-")));
  execFileSync("git", ["init", "-q"], { cwd: folder });
  fs.writeFileSync(path.join(folder, "a.txt"), "hello\n");
  key = loadOrCreateKey(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-key-")), "aistudio-key"));
  t = makeDeps(folder);
  server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  const app = createAiStudioApp({ deps: t.deps, key, port, log: (l) => logs.push(l) });
  server.on("request", (req, res) => {
    res.setHeader("connection", "close");
    app(req, res);
  });
});

after(async () => {
  await t.deps.processes.stopAll();
  await new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
});

type Reply = { status: number; body: Record<string, unknown> };

// http.request, not fetch, so a test can send any Host and Origin.
function request(method: string, route: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const headers: Record<string, string> = {
    host: `127.0.0.1:${port}`,
    authorization: `Bearer ${key}`,
    origin: EXTENSION,
    ...(payload ? { "content-type": "application/json" } : {}),
    ...opts.headers,
  };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: route, headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

test("the endpoint refuses a wrong key, a web page's origin and a rebinding host", async () => {
  assert.equal((await request("GET", "/aistudio/declarations", { headers: { authorization: "Bearer wrong" } })).status, 401);
  assert.equal((await request("GET", "/aistudio/declarations", { headers: { authorization: "" } })).status, 401);
  assert.equal((await request("GET", "/aistudio/declarations", { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await request("GET", "/aistudio/declarations", { headers: { host: `attacker.example:${port}` } })).status, 403);
  assert.ok(logs.some((l) => l.includes("refused a request from https://evil.example")), logs.join("\n"));
});

test("declarations are Snowgate's tools in AI Studio's form, without the approval tool", async () => {
  const r = await request("GET", "/aistudio/declarations");
  assert.equal(r.status, 200);
  assert.equal(r.body.folder, folder);
  const declarations = r.body.declarations as Array<{ name: string; parameters: Record<string, unknown> }>;
  const names = declarations.map((d) => d.name);
  assert.ok(names.includes("read_file") && names.includes("run_command") && names.includes("project_map"), names.join(" "));
  assert.ok(!names.some((n) => n.startsWith("approve_command_")), names.join(" "));
  assert.ok(declarations.every((d) => d.parameters.type === "object" && !("$schema" in d.parameters)));
  // The tools the extension can ask about: the ones that change things.
  const changes = r.body.changes as string[];
  for (const name of ["write_file", "edit_file", "run_command", "start_process"]) assert.ok(changes.includes(name), name);
  for (const name of ["read_file", "run_readonly_command", "project_map", "get_context"]) assert.ok(!changes.includes(name), name);
  assert.ok(declarations.every((d) => !("changes" in d)), "declarations stay as AI Studio accepts them");
  // AI Studio has no MCP instructions, so they come along for System instructions.
  const instructions = String(r.body.instructions);
  assert.match(instructions, new RegExp(`You work in the folder ${folder.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
  assert.match(instructions, /## In Google AI Studio/);
  assert.match(instructions, /Do not add a prefix such as snowgate__/);
});

test("a call answers with the tool's output, and a tool error as error", async () => {
  const ok = await request("POST", "/aistudio/call", { body: { turnId: "turn-1", name: "read_file", args: { path: "a.txt" } } });
  assert.equal(ok.body.kind, "answer");
  assert.match((ok.body.response as { output: string }).output, /hello/);
  const missing = await request("POST", "/aistudio/call", { body: { turnId: "turn-2", name: "read_file", args: { path: "nope.txt" } } });
  assert.ok("error" in (missing.body.response as object));
  assert.equal((await request("POST", "/aistudio/call", { body: { turnId: "turn-3", name: "read_file" } })).status, 400);
});

test("a command that needs approval waits, and runs once after approve", async () => {
  const asked = await request("POST", "/aistudio/call", { body: { turnId: "turn-4", name: "run_command", args: { command: "ls .." } } });
  assert.equal(asked.body.kind, "needs_approval");
  assert.equal(asked.body.command, "ls ..");
  // The guard's own words, to follow "It needs your OK because it …".
  assert.match(String(asked.body.reason), /^uses a path outside the shared folder/);

  const ran = await request("POST", "/aistudio/approve", { body: { turnId: "turn-4", command: "ls .." } });
  assert.equal(ran.body.kind, "answer");
  assert.match((ran.body.response as { output: string }).output, /^exit 0/);

  // The same turn asked again gets the same result, without a second run.
  const repeat = await request("POST", "/aistudio/approve", { body: { turnId: "turn-4", command: "ls .." } });
  assert.deepEqual(repeat.body, ran.body);
  // Another turn with the same command is not approved by that click.
  const other = await request("POST", "/aistudio/approve", { body: { turnId: "turn-5", command: "ls .." } });
  assert.match((other.body.response as { error: string }).error, /not waiting for approval/);
});

test("the approval tool cannot be called as an ordinary tool", async () => {
  const r = await request("POST", "/aistudio/call", { body: { turnId: "turn-6", name: "approve_command_abc123", args: { command: "ls .." } } });
  assert.match((r.body.response as { error: string }).error, /not available in AI Studio/);
});

test("the key is made once and kept", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-key-")), "aistudio-key");
  const first = loadOrCreateKey(file);
  assert.equal(loadOrCreateKey(file), first);
  assert.match(first, /^[A-Za-z0-9_-]{32}$/);
  fs.writeFileSync(file, "short");
  assert.throws(() => loadOrCreateKey(file), /does not hold a Snowgate key/);
});

test("a call asked twice for the same turn runs once, also while the first is still running", async () => {
  const body = { turnId: "turn-7", name: "run_command", args: { command: "sleep 0.3; echo run >> runs.txt" } };
  const [first, second] = await Promise.all([request("POST", "/aistudio/call", { body }), request("POST", "/aistudio/call", { body })]);
  const third = await request("POST", "/aistudio/call", { body });
  assert.deepEqual(second.body, first.body);
  assert.deepEqual(third.body, first.body);
  assert.equal(fs.readFileSync(path.join(folder, "runs.txt"), "utf8"), "run\n");
});

test("speech: a job goes to the extension and comes back as a file, and refusals say why", async () => {
  const made = await request("POST", "/aistudio/speech", { body: { text: " Hello there ", voice: "Kore", out: path.join(folder, "hello.wav") } });
  assert.equal(made.status, 201);
  const id = made.body.id as string;
  const next = await request("GET", "/aistudio/speech/next");
  assert.deepEqual(next.body.job, { id, text: "Hello there", voice: "Kore", file: path.join(folder, "hello.wav"), autoRun: false });
  assert.deepEqual((await request("GET", `/aistudio/speech/${id}`)).body, { kind: "waiting" });
  assert.deepEqual(next.body.waiting, [id]);
  assert.equal((await request("POST", "/aistudio/speech/allow", { body: { ids: [] } })).status, 400);
  assert.equal((await request("POST", "/aistudio/speech/allow", { body: { ids: [id] } })).status, 200);
  assert.equal(((await request("GET", "/aistudio/speech/next")).body.job as { autoRun: boolean }).autoRun, true);

  const saved = await request("POST", `/aistudio/speech/${id}/audio`, { body: { wav: wavOf(1).toString("base64"), voice: "Kore", style: "" } });
  assert.equal(saved.body.kind, "done");
  assert.deepEqual(fs.readFileSync(path.join(folder, "hello.wav")), wavOf(1));
  assert.deepEqual((await request("GET", "/aistudio/speech/next")).body, { job: null, waiting: [] });
  assert.equal((await request("DELETE", `/aistudio/speech/${id}`)).status, 409);

  const taken = await request("POST", "/aistudio/speech", { body: { text: "x", out: path.join(folder, "hello.wav") } });
  assert.equal(taken.status, 400);
  assert.match(String(taken.body.error), /exists already/);
  const outside = await request("POST", "/aistudio/speech", { body: { text: "x", out: "/elsewhere/x.wav" } });
  assert.match(String(outside.body.error), /outside the shared folder/);
  const twoLines = await request("POST", "/aistudio/speech", { body: { text: "x", style: "calm\nwarm", out: path.join(folder, "y.wav") } });
  assert.match(String(twoLines.body.error), /style: must be one line/);
  assert.equal((await request("GET", "/aistudio/speech/unknown")).status, 404);
  assert.equal((await request("GET", "/aistudio/speech/next", { headers: { authorization: "Bearer wrong" } })).status, 401);
});

test("speech: a five-minute clip fits in one request", async () => {
  const made = await request("POST", "/aistudio/speech", { body: { text: "long", out: path.join(folder, "long.wav") } });
  const saved = await request("POST", `/aistudio/speech/${made.body.id as string}/audio`, { body: { wav: wavOf(330).toString("base64"), voice: "Kore", style: "" } });
  assert.equal(saved.body.kind, "done");
  assert.equal(saved.body.seconds, 330);
});

test("speech alone: the same checks, no tools, and no way to call or approve one", async () => {
  const speech = http.createServer();
  await new Promise<void>((resolve) => speech.listen(0, "127.0.0.1", resolve));
  const own = (speech.address() as AddressInfo).port;
  speech.on("request", createSpeechApp({ folder, key, port: own, log: () => {} }));
  try {
    const ask = (route: string, headers: Record<string, string> = {}, method = "GET") =>
      fetch(`http://127.0.0.1:${own}${route}`, { method, headers: { authorization: `Bearer ${key}`, connection: "close", "content-type": "application/json", ...headers }, ...(method === "POST" ? { body: JSON.stringify({ turnId: "t", name: "read_file", args: { path: "a.txt" }, command: "ls" }) } : {}) });
    assert.equal((await ask("/aistudio/speech", { authorization: "Bearer wrong" })).status, 401);
    assert.equal((await ask("/aistudio/speech", { origin: "https://evil.example" })).status, 403);
    assert.deepEqual(((await (await ask("/aistudio/declarations")).json()) as { declarations: unknown[] }).declarations, []);
    assert.equal((await ask("/aistudio/call", {}, "POST")).status, 404);
    assert.equal((await ask("/aistudio/approve", {}, "POST")).status, 404);
    // Only the extension's page counts as open, not the command line asking.
    assert.deepEqual(await (await ask("/aistudio/speech")).json(), { folder, pageOpen: false, dialogs: true });
    await ask("/aistudio/speech/next");
    assert.deepEqual(await (await ask("/aistudio/speech")).json(), { folder, pageOpen: true, dialogs: true });
  } finally {
    speech.closeAllConnections();
    speech.close();
  }
});

test("a wrong key is told once, not at every request", async () => {
  const lines: string[] = [];
  const own = http.createServer();
  await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve));
  const ownPort = (own.address() as AddressInfo).port;
  own.on("request", createSpeechApp({ folder, key, port: ownPort, log: (l) => lines.push(l) }));
  try {
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`http://127.0.0.1:${ownPort}/aistudio/speech/next`, { headers: { authorization: "Bearer wrong", connection: "close" } });
      assert.equal(res.status, 401);
    }
  } finally {
    own.closeAllConnections();
    own.close();
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /wrong key.*aistudio-key/);
});

test("speech: a dialog reaches a new extension, and an old one makes it fail instead of filling in a wrong text", async () => {
  const lines = [{ voice: "Puck", style: "shy", text: "Oh." }, { voice: "Kore", text: "Hello." }];
  const submit = (body: object) => request("POST", "/aistudio/speech", { body });
  const made = await submit({ lines, out: path.join(folder, "scene.wav") });
  assert.equal(made.status, 201);
  const job = (await request("GET", "/aistudio/speech/next?dialogs=1")).body.job as { id: string; lines: unknown };
  assert.deepEqual(job.lines, lines);
  await request("GET", "/aistudio/speech/next");
  const state = (await request("GET", `/aistudio/speech/${job.id}`)).body;
  assert.equal(state.kind, "failed");
  assert.match(String(state.error), /too old for dialogs/);

  const out = path.join(folder, "other.wav");
  assert.match(String((await submit({ lines: [...lines, { voice: "Leda", text: "x" }], out })).body.error), /at most 2 voices/);
  assert.match(String((await submit({ lines: Array.from({ length: 51 }, () => lines[0]), out })).body.error), /at most 50 lines/);
  assert.match(String((await submit({ lines: [{ voice: "Puck", text: "x".repeat(5001) }], out })).body.error), /at most 5000 characters/);
});

test("speech: a refusal by AI Studio is told in the terminal, and the clip keeps waiting", async () => {
  const id = (await request("POST", "/aistudio/speech", { body: { text: "x", out: path.join(folder, "refused.wav") } })).body.id as string;
  assert.equal((await request("POST", `/aistudio/speech/${id}/refused`, { body: { reason: "permission denied", clips: 12, minutes: 9 } })).status, 200);
  assert.ok(logs.some((l) => /refused\.wav: AI Studio made no clip \(permission denied\) after 12 clips in 9 min/.test(l)), logs.join("\n"));
  assert.deepEqual((await request("GET", `/aistudio/speech/${id}`)).body, { kind: "waiting" });
  await request("DELETE", `/aistudio/speech/${id}`);
});
