import { test } from "node:test";
import assert from "node:assert/strict";
import { cloudflaredRunArgs, TUNNEL_NAME } from "../../src/tunnel/cloudflare.ts";

test("cloudflared runs the named tunnel to 127.0.0.1:8000, with JSON logs and no debug logging", () => {
  const args = cloudflaredRunArgs({ port: 8000 });
  assert.deepEqual(args, ["tunnel", "--no-autoupdate", "--output", "json", "run", "--url", "http://127.0.0.1:8000", TUNNEL_NAME]);
  assert.equal(TUNNEL_NAME, "supergateway-gemini");
  assert.equal(args.includes("debug"), false);
});
