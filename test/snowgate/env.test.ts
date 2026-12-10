import { test } from "node:test";
import assert from "node:assert/strict";
import { commandEnv } from "../../src/snowgate/env.ts";

const env = {
  GH_TOKEN: "t",
  NPM_TOKEN: "t",
  AWS_SECRET_ACCESS_KEY: "t",
  NGROK_AUTHTOKEN: "t",
  SNOWGATE_X: "t",
  OPENAI_API_KEY: "t",
  DB_PASSWORD: "t",
  SSH_AUTH_SOCK: "/tmp/agent.sock",
  PATH: "/usr/bin",
  HOME: "/home/me",
};

test("commands get no tokens, keys or passwords, but keep the SSH agent, PATH and HOME", () => {
  const out = commandEnv(env, { confirmed: false });
  for (const name of ["GH_TOKEN", "NPM_TOKEN", "AWS_SECRET_ACCESS_KEY", "NGROK_AUTHTOKEN", "SNOWGATE_X", "OPENAI_API_KEY", "DB_PASSWORD"]) {
    assert.equal(out[name], undefined, name);
  }
  assert.equal(out.SSH_AUTH_SOCK, "/tmp/agent.sock");
  assert.equal(out.PATH, "/usr/bin");
  assert.equal(out.HOME, "/home/me");
  assert.equal(out.SNOWGATE, "1");
});

test("a command the person confirmed with a code gets the full environment", () => {
  const out = commandEnv(env, { confirmed: true });
  assert.equal(out.GH_TOKEN, "t");
  assert.equal(out.SNOWGATE, "1");
});
