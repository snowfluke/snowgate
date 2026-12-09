import { test } from "node:test";
import assert from "node:assert/strict";
import { stripRoots } from "../../src/proxy/mcpProxy.ts";
import { escapeConfigValue } from "../../src/gateway/supergateway.ts";

const initialize = {
  jsonrpc: "2.0",
  id: "b87da475-0",
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: { roots: { listChanged: true }, sampling: {} },
    clientInfo: { name: "mcp", version: "0.1.0" },
  },
};

test("initialize loses roots and keeps sampling", () => {
  const out = stripRoots(structuredClone(initialize)) as typeof initialize;
  assert.deepEqual(out.params.capabilities, { sampling: {} });
  assert.equal(out.params.protocolVersion, "2025-11-25");
});

test("other messages come back unchanged", () => {
  const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_file", arguments: { roots: 1 } } };
  assert.deepEqual(stripRoots(structuredClone(call)), call);
});

test("an array of messages is handled message by message", () => {
  const out = stripRoots([structuredClone(initialize), { jsonrpc: "2.0", method: "notifications/initialized" }]) as unknown[];
  assert.deepEqual((out[0] as typeof initialize).params.capabilities, { sampling: {} });
  assert.deepEqual(out[1], { jsonrpc: "2.0", method: "notifications/initialized" });
});

test("non-object input comes back unchanged", () => {
  assert.equal(stripRoots("text"), "text");
  assert.equal(stripRoots(null), null);
  assert.deepEqual(stripRoots({ method: "initialize" }), { method: "initialize" });
});

test("escapeConfigValue doubles every $", () => {
  assert.equal(escapeConfigValue("a $HOME b"), "a $$HOME b");
  assert.equal(escapeConfigValue("${X}$$"), "$${X}$$$$");
});
