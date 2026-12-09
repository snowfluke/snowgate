// Gemini opens a new MCP session for each chat turn and never closes it
// (seen in the live test on 2026-12-09). Each session runs its own filesystem
// server, so a session that nobody uses must end on its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startGateway } from "../../src/gateway/supergateway.ts";

function childCount(parentPid: number): number {
  try {
    return execFileSync("pgrep", ["-P", String(parentPid)], { encoding: "utf8" }).trim().split("\n").filter(Boolean).length;
  } catch {
    return 0; // pgrep exits 1 when it finds nothing
  }
}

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

test("a session nobody uses ends after the idle timeout, and its server process stops", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-timeout-"));
  const gateway = await startGateway({ folder, sessionIdleMs: 500 });
  try {
    await initialize(gateway.mcpUrl, gateway.apiKey);
    await initialize(gateway.mcpUrl, gateway.apiKey);
    assert.equal(childCount(gateway.child.pid!), 2);
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(childCount(gateway.child.pid!), 0);
  } finally {
    await gateway.stop();
  }
});
