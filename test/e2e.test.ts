// The whole path on this machine, without ngrok: OAuth as Gemini does it,
// then MCP through the proxy, supergateway and the filesystem server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { startGateway, type Gateway } from "../src/gateway/supergateway.ts";
import { createMcpProxy } from "../src/proxy/mcpProxy.ts";
import { startTestApp, type TestApp } from "./helpers/testApp.ts";
import { connectWithOAuth } from "./helpers/oauthClient.ts";

let folder: string;
let outsideFile: string;
let gateway: Gateway;
let app: TestApp;
let token: string;
let client: Client;

type ToolResult = { isError?: boolean; content: { type: string; text?: string }[] };

function textOf(result: unknown): string {
  return (result as ToolResult).content.map((c) => c.text ?? "").join("\n");
}

async function connectClient(): Promise<Client> {
  const c = new Client({ name: "gemini-like", version: "0.1.0" }, { capabilities: { roots: { listChanged: true } } });
  // Gemini declares roots; answer like a client that has some.
  c.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: [{ uri: "file:///" }] }));
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", app.base), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await c.connect(transport);
  return c;
}

before(async () => {
  // realpath: on macOS the temp dir is under /var, a symlink to /private/var.
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sgg-e2e-")));
  folder = path.join(parent, "my project's $HOME dir");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "hello.txt"), "hi");
  outsideFile = path.join(parent, "secret.txt");
  fs.writeFileSync(outsideFile, "secret");
  fs.symlinkSync(outsideFile, path.join(folder, "out.txt"));

  gateway = await startGateway({ folder });
  app = await startTestApp({ mcpHandler: createMcpProxy({ upstream: gateway.mcpUrl, apiKey: gateway.apiKey }) });
  token = (await connectWithOAuth(app.base, app.readCode)).accessToken;
  client = await connectClient();
});

after(async () => {
  await client?.close();
  await app?.close();
  await gateway?.stop();
});

test("tools/list includes the file tools", async () => {
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const name of ["read_text_file", "write_file", "edit_file", "list_directory"]) assert.ok(names.includes(name), name);
});

// Must be the first tools/call: if "roots" reached the filesystem server, it
// would wait for a roots/list answer that never arrives, and this call would
// hang for the SDK's 60-second timeout.
test("the first tool call answers within 5 seconds", async () => {
  const result = await client.callTool({ name: "list_allowed_directories", arguments: {} }, undefined, { timeout: 5000 });
  assert.ok(textOf(result).includes(folder), textOf(result));
});

test("read hello.txt in a folder whose name has a space, a quote and $", async () => {
  const result = await client.callTool({ name: "read_text_file", arguments: { path: path.join(folder, "hello.txt") } });
  assert.equal(textOf(result), "hi");
});

test("write then read new.txt", async () => {
  const file = path.join(folder, "new.txt");
  const write = (await client.callTool({ name: "write_file", arguments: { path: file, content: "from gemini" } })) as ToolResult;
  assert.notEqual(write.isError, true, textOf(write));
  assert.equal(fs.readFileSync(file, "utf8"), "from gemini");
  assert.equal(textOf(await client.callTool({ name: "read_text_file", arguments: { path: file } })), "from gemini");
});

test("a symlink to a file outside the folder, and an absolute outside path, are refused", async () => {
  for (const p of [path.join(folder, "out.txt"), outsideFile, "/etc/hosts"]) {
    const result = (await client.callTool({ name: "read_text_file", arguments: { path: p } })) as ToolResult;
    assert.equal(result.isError, true, `${p} should be refused`);
    assert.notEqual(textOf(result), "secret");
  }
});

test("aborting a request mid-flight does not break the next one", async () => {
  const controller = new AbortController();
  const res = await fetch(new URL("/mcp", app.base), {
    method: "POST",
    signal: controller.signal,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "abort", version: "1" } },
    }),
  });
  assert.equal(res.status, 200);
  controller.abort();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(textOf(await client.callTool({ name: "read_text_file", arguments: { path: path.join(folder, "hello.txt") } })), "hi");
});

test("an unknown mcp-session-id → 404, so the client starts a new session", async () => {
  const res = await fetch(new URL("/mcp", app.base), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-session-id": "does-not-exist",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }),
  });
  assert.equal(res.status, 404);
});

test("the internal key never reaches the client", async () => {
  const res = await fetch(new URL("/mcp", app.base), { method: "POST", headers: { authorization: "Bearer wrong" } });
  assert.equal(res.status, 401);
  assert.equal((await res.text()).includes(gateway.apiKey), false);
});
