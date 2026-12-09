import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ngrokArgs, parseNgrokLogLine } from "../../src/tunnel/ngrok.ts";

function fixture(name: string): string {
  return fs.readFileSync(new URL(`../fixtures/ngrok/${name}`, import.meta.url), "utf8").trim();
}

test("the started-tunnel line gives the public URL", () => {
  assert.deepEqual(parseNgrokLogLine(fixture("started.jsonl")), { kind: "url", url: "https://abcd-1234.ngrok-free.app" });
});

test("a bad authtoken is an error that keeps ngrok's code", () => {
  const event = parseNgrokLogLine(fixture("bad-authtoken.jsonl"));
  assert.equal(event?.kind, "error");
  assert.ok(event?.kind === "error" && event.message.includes("ERR_NGROK_105"));
});

test("the free tier's session limit is an error that keeps ngrok's code", () => {
  const event = parseNgrokLogLine(fixture("session-limit.jsonl"));
  assert.ok(event?.kind === "error" && event.message.includes("ERR_NGROK_108"));
});

test("unrelated lines and non-JSON give nothing", () => {
  assert.equal(parseNgrokLogLine('{"lvl":"info","msg":"update available","obj":"updater"}'), undefined);
  assert.equal(parseNgrokLogLine("not json"), undefined);
  assert.equal(parseNgrokLogLine(""), undefined);
});

test("ngrok runs without its local traffic inspector, which would keep every token and code", () => {
  assert.ok(ngrokArgs({ port: 8000 }).includes("--inspect=false"));
  assert.deepEqual(ngrokArgs({ port: 8000, domain: "a.ngrok-free.app" }).slice(-2), ["--url", "https://a.ngrok-free.app"]);
});
