import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCliArgs } from "../../src/cli/args.ts";

const USAGE = "Usage: supergateway-gemini <folder> [--domain <name>.ngrok-free.app | --cloudflare <hostname>]";

test("a folder alone uses ngrok", () => {
  assert.deepEqual(parseCliArgs(["./x"]), { kind: "run", folder: "./x", tunnel: { kind: "ngrok" } });
});

test("a folder and an ngrok domain", () => {
  assert.deepEqual(parseCliArgs(["./x", "--domain", "a.ngrok-free.app"]), {
    kind: "run",
    folder: "./x",
    tunnel: { kind: "ngrok", domain: "a.ngrok-free.app" },
  });
});

test("a domain pasted with https:// and a trailing slash is cleaned", () => {
  assert.deepEqual(parseCliArgs(["./x", "--domain", "https://a.ngrok-free.app/"]), {
    kind: "run",
    folder: "./x",
    tunnel: { kind: "ngrok", domain: "a.ngrok-free.app" },
  });
});

test("a folder and a Cloudflare hostname", () => {
  assert.deepEqual(parseCliArgs(["./x", "--cloudflare", "https://gemini.awala.my.id/"]), {
    kind: "run",
    folder: "./x",
    tunnel: { kind: "cloudflare", hostname: "gemini.awala.my.id" },
  });
});

test("--domain and --cloudflare together → error with the usage line", () => {
  assert.throws(
    () => parseCliArgs(["./x", "--domain", "a.ngrok-free.app", "--cloudflare", "gemini.awala.my.id"]),
    (err: Error) => err.message.includes(USAGE),
  );
});

test("setup-cloudflare with a hostname", () => {
  assert.deepEqual(parseCliArgs(["setup-cloudflare", "gemini.awala.my.id"]), {
    kind: "setup-cloudflare",
    hostname: "gemini.awala.my.id",
  });
});

test("setup-cloudflare without a hostname, or with a bare word → error", () => {
  assert.throws(() => parseCliArgs(["setup-cloudflare"]), (err: Error) => err.message.includes("setup-cloudflare <hostname>"));
  assert.throws(() => parseCliArgs(["setup-cloudflare", "gemini"]), (err: Error) => err.message.includes("gemini"));
});

test("--help", () => {
  assert.deepEqual(parseCliArgs(["--help"]), { kind: "help" });
});

test("no folder → error with the usage line", () => {
  assert.throws(() => parseCliArgs([]), (err: Error) => err.message.includes(USAGE));
});

test("two folders or an unknown option → error with the usage line", () => {
  assert.throws(() => parseCliArgs(["a", "b"]), (err: Error) => err.message.includes(USAGE));
  assert.throws(() => parseCliArgs(["a", "--port", "1"]), (err: Error) => err.message.includes(USAGE));
});
