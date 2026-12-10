import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadSavedTunnel, saveTunnel } from "../../src/cli/config.ts";

function tempFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sgg-config-")), "config.json");
}

test("a missing file → undefined", () => {
  assert.equal(loadSavedTunnel(tempFile()), undefined);
});

test("an ngrok domain and a Cloudflare hostname round-trip", () => {
  const f = tempFile();
  saveTunnel(f, { kind: "ngrok", domain: "a.ngrok-free.app" });
  assert.deepEqual(loadSavedTunnel(f), { kind: "ngrok", domain: "a.ngrok-free.app" });
  saveTunnel(f, { kind: "cloudflare", hostname: "gemini.example.com" });
  assert.deepEqual(loadSavedTunnel(f), { kind: "cloudflare", hostname: "gemini.example.com" });
  assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")), { version: 1, tunnel: { kind: "cloudflare", hostname: "gemini.example.com" } });
});

test("saving creates the folder", () => {
  const f = path.join(path.dirname(tempFile()), "sub", "config.json");
  saveTunnel(f, { kind: "ngrok", domain: "a.ngrok-free.app" });
  assert.ok(fs.existsSync(f));
});

test("bad JSON → an error that names the file and says to fix or delete it", () => {
  const f = tempFile();
  fs.writeFileSync(f, "{");
  assert.throws(
    () => loadSavedTunnel(f),
    (e: Error) => e.message.includes(f) && /not valid JSON/.test(e.message) && /delete it/.test(e.message),
  );
});

test("a wrong shape → the same kind of error", () => {
  const shapes = [
    { version: 2, tunnel: { kind: "ngrok", domain: "a.ngrok-free.app" } },
    { version: 1 },
    { version: 1, tunnel: { kind: "ngrok", domain: 5 } },
    { version: 1, tunnel: { kind: "cloudflare", hostname: "https://x/" } },
    { version: 1, tunnel: { kind: "ftp", host: "a.b" } },
    [],
    null,
  ];
  for (const shape of shapes) {
    const f = tempFile();
    fs.writeFileSync(f, JSON.stringify(shape));
    assert.throws(
      () => loadSavedTunnel(f),
      (e: Error) => e.message.includes(f) && /delete it/.test(e.message),
      JSON.stringify(shape),
    );
  }
});
