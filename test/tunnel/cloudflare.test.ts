import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { cloudflaredRunArgs, parseCloudflaredLine, TUNNEL_NAME } from "../../src/tunnel/cloudflare.ts";

test("cloudflared runs the named tunnel to 127.0.0.1:8000, with JSON logs and no debug logging", () => {
  const args = cloudflaredRunArgs({ port: 8000 });
  assert.deepEqual(args, ["tunnel", "--no-autoupdate", "--output", "json", "run", "--url", "http://127.0.0.1:8000", TUNNEL_NAME]);
  assert.equal(TUNNEL_NAME, "supergateway-gemini");
  assert.equal(args.includes("debug"), false);
});

function fixture(name: string): string {
  return fs.readFileSync(new URL(`../fixtures/cloudflared/${name}`, import.meta.url), "utf8").trim();
}

test("the registered-connection line means the tunnel is up", () => {
  assert.deepEqual(parseCloudflaredLine(fixture("registered.jsonl")), { kind: "connected" });
});

test("an error line keeps cloudflared's message and error", () => {
  const event = parseCloudflaredLine(fixture("dial-error.jsonl"));
  assert.equal(event?.kind, "error");
  assert.ok(event?.kind === "error" && event.message.includes("failed to dial to edge"));
});

test("info lines and non-JSON give nothing", () => {
  assert.equal(parseCloudflaredLine('{"level":"info","message":"Starting tunnel"}'), undefined);
  assert.equal(parseCloudflaredLine("not json"), undefined);
});
