import { test } from "node:test";
import assert from "node:assert/strict";
import { planSetup, routeDnsProblem } from "../../src/cli/setupCloudflare.ts";

test("a first setup logs in, creates the tunnel and routes the hostname", () => {
  assert.deepEqual(planSetup({ loggedIn: false, tunnelExists: false }), ["login", "create", "route"]);
});

test("a second setup only routes the hostname", () => {
  assert.deepEqual(planSetup({ loggedIn: true, tunnelExists: true }), ["route"]);
});

test("an existing DNS record stops the setup with a plain-words fix", () => {
  const output =
    "Failed to add route: code: 1003, reason: Failed to create record gemini.awala.my.id with err An A, AAAA, or CNAME record with that host already exists.";
  const problem = routeDnsProblem("gemini.awala.my.id", output);
  assert.equal(problem?.what, "A DNS record for gemini.awala.my.id already exists, so the setup did not change it.");
  assert.ok(problem?.fix.includes("Cloudflare dashboard"));
});

test("any other route failure keeps cloudflared's message", () => {
  const problem = routeDnsProblem("gemini.awala.my.id", "Failed to add route: some other reason");
  assert.ok(problem?.what.includes("some other reason"));
});
