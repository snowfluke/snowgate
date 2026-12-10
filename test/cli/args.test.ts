import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCliArgs } from "../../src/cli/args.ts";

const USAGE = "Usage: snowgate <folder> [--domain <name>.ngrok-free.app | --cloudflare <hostname> | --random-url]";

test("a folder alone uses the saved tunnel", () => {
  assert.deepEqual(parseCliArgs(["./x"]), { kind: "run", folder: "./x", tunnel: "saved" });
});

test("--random-url asks for a random ngrok URL", () => {
  assert.deepEqual(parseCliArgs(["./x", "--random-url"]), { kind: "run", folder: "./x", tunnel: { kind: "ngrok" } });
});

test("--random-url with --domain or --cloudflare → error with the usage line", () => {
  assert.throws(() => parseCliArgs(["./x", "--random-url", "--domain", "a.ngrok-free.app"]), (err: Error) => err.message.includes(USAGE));
  assert.throws(() => parseCliArgs(["./x", "--random-url", "--cloudflare", "gemini.example.com"]), (err: Error) => err.message.includes(USAGE));
});

test("a folder and an ngrok domain", () => {
  assert.deepEqual(parseCliArgs(["./x", "--domain", "a.ngrok-free.app"]), {
    kind: "run",
    folder: "./x",
    tunnel: { kind: "ngrok", domain: "a.ngrok-free.app" },
  });
});

test("--domain that is not a hostname → error, so it is never saved", () => {
  assert.throws(() => parseCliArgs(["./x", "--domain", "my domain"]), (err: Error) => err.message.includes("is not a hostname"));
  assert.throws(() => parseCliArgs(["./x", "--domain", "localhost"]), (err: Error) => err.message.includes("is not a hostname"));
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

test("--version, -v and update", () => {
  assert.deepEqual(parseCliArgs(["--version"]), { kind: "version" });
  assert.deepEqual(parseCliArgs(["-v"]), { kind: "version" });
  assert.deepEqual(parseCliArgs(["update"]), { kind: "update" });
  assert.deepEqual(parseCliArgs(["./update"]), { kind: "run", folder: "./update", tunnel: "saved" });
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
