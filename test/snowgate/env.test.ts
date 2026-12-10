import { test } from "node:test";
import assert from "node:assert/strict";
import { commandEnv, withSafeGit } from "../../src/snowgate/env.ts";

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

test("read-only commands get git settings that keep repository programs from running", () => {
  const out = withSafeGit({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "me" });
  assert.equal(out.GIT_CONFIG_COUNT, "3");
  assert.equal(out.GIT_CONFIG_KEY_0, "user.name");
  assert.deepEqual([out.GIT_CONFIG_KEY_1, out.GIT_CONFIG_VALUE_1], ["core.fsmonitor", "false"]);
  assert.deepEqual([out.GIT_CONFIG_KEY_2, out.GIT_CONFIG_VALUE_2], ["safe.bareRepository", "explicit"]);
});

test("git's author settings stay, although their names contain AUTH", () => {
  const out = commandEnv({ GIT_AUTHOR_NAME: "Me", GIT_AUTHOR_EMAIL: "me@example.com", OAUTH_TOKEN: "t", GH_AUTH: "t" }, { confirmed: false });
  assert.equal(out.GIT_AUTHOR_NAME, "Me");
  assert.equal(out.GIT_AUTHOR_EMAIL, "me@example.com");
  assert.equal(out.OAUTH_TOKEN, undefined);
  assert.equal(out.GH_AUTH, undefined);
});
