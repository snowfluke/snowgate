// Gemini opens a new MCP session for each chat turn and never closes it
// (seen in the live test on 2026-12-09). Each session runs its own filesystem
// server, so a session that nobody uses must end on its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startGateway } from "../../src/gateway/supergateway.ts";
import { childProcesses, processesWith } from "../helpers/processes.ts";

async function initialize(mcpUrl: URL, apiKey: string): Promise<void> {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    }),
  });
  assert.equal(res.status, 200);
  await res.text();
}

// Listing processes on Windows starts PowerShell, which takes a second or two,
// so the idle timeout there must outlast the first count.
const IDLE_MS = process.platform === "win32" ? 5000 : 500;

test("a session nobody uses ends after the idle timeout, and its server process stops", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-timeout-"));
  const gateway = await startGateway({ folder, sessionIdleMs: IDLE_MS });
  try {
    await initialize(gateway.mcpUrl, gateway.apiKey);
    await initialize(gateway.mcpUrl, gateway.apiKey);
    assert.equal(childProcesses(gateway.child.pid!).length, 2);
    await new Promise((r) => setTimeout(r, IDLE_MS + 1500));
    assert.equal(childProcesses(gateway.child.pid!).length, 0);
  } finally {
    await gateway.stop();
  }
});

test("stop() leaves no filesystem server running, also with open sessions", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-stop-"));
  const gateway = await startGateway({ folder });
  await initialize(gateway.mcpUrl, gateway.apiKey);
  await initialize(gateway.mcpUrl, gateway.apiKey);
  assert.equal(processesWith(folder).length, 2);
  await gateway.stop();
  // A server whose stdin closed may need a moment to exit.
  for (let i = 0; i < 20 && processesWith(folder).length > 0; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(processesWith(folder), []);
});
