import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCliArgs } from "../../src/cli/args.ts";

const USAGE = "Usage: supergateway-gemini <folder> [--domain <name>.ngrok-free.app]";

test("a folder alone", () => {
  assert.deepEqual(parseCliArgs(["./x"]), { kind: "run", folder: "./x" });
});

test("a folder and a domain", () => {
  assert.deepEqual(parseCliArgs(["./x", "--domain", "a.ngrok-free.app"]), { kind: "run", folder: "./x", domain: "a.ngrok-free.app" });
});

test("a domain pasted with https:// and a trailing slash is cleaned", () => {
  assert.deepEqual(parseCliArgs(["./x", "--domain", "https://a.ngrok-free.app/"]), { kind: "run", folder: "./x", domain: "a.ngrok-free.app" });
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
