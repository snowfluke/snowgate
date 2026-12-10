import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chooseTunnel, loadSavedTunnel, pickTunnel, savedTunnelLine, saveTunnel, setupDoneLine } from "../../src/cli/config.ts";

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

test("chooseTunnel: a domain flag wins over the saved one and is saved", () => {
  const flag = { kind: "ngrok", domain: "b.ngrok-free.app" } as const;
  assert.deepEqual(chooseTunnel(flag, { kind: "ngrok", domain: "a.ngrok-free.app" }), {
    choice: flag,
    from: "flag",
    save: { kind: "ngrok", domain: "b.ngrok-free.app" },
  });
});

test("chooseTunnel: a Cloudflare flag with nothing saved is saved", () => {
  const flag = { kind: "cloudflare", hostname: "g.example.com" } as const;
  assert.deepEqual(chooseTunnel(flag, undefined), { choice: flag, from: "flag", save: { kind: "cloudflare", hostname: "g.example.com" } });
});

test("chooseTunnel: --random-url uses a random URL and saves nothing", () => {
  assert.deepEqual(chooseTunnel({ kind: "ngrok" }, { kind: "ngrok", domain: "a.ngrok-free.app" }), {
    choice: { kind: "ngrok" },
    from: "flag",
    save: undefined,
  });
});

test("chooseTunnel: no flag uses the saved tunnel and saves nothing", () => {
  assert.deepEqual(chooseTunnel("saved", { kind: "ngrok", domain: "a.ngrok-free.app" }), {
    choice: { kind: "ngrok", domain: "a.ngrok-free.app" },
    from: "saved",
    save: undefined,
  });
  assert.deepEqual(chooseTunnel("saved", { kind: "cloudflare", hostname: "g.example.com" }), {
    choice: { kind: "cloudflare", hostname: "g.example.com" },
    from: "saved",
    save: undefined,
  });
});

test("chooseTunnel: no flag and nothing saved → a random ngrok URL", () => {
  assert.deepEqual(chooseTunnel("saved", undefined), { choice: { kind: "ngrok" }, from: "default", save: undefined });
});

test("savedTunnelLine names the saved tunnel and the flags that change it", () => {
  assert.equal(
    savedTunnelLine({ kind: "ngrok", domain: "a.ngrok-free.app" }),
    "Using the saved domain a.ngrok-free.app. To use another one, pass --domain, --cloudflare or --random-url.",
  );
  assert.equal(
    savedTunnelLine({ kind: "cloudflare", hostname: "g.example.com" }),
    "Using the saved Cloudflare hostname g.example.com. To use another one, pass --domain, --cloudflare or --random-url.",
  );
});

test("pickTunnel: a flag starts even when the saved file is bad, and does not read it", () => {
  const f = tempFile();
  fs.writeFileSync(f, "{");
  const flag = { kind: "ngrok", domain: "b.ngrok-free.app" } as const;
  assert.deepEqual(pickTunnel(flag, f), { pick: chooseTunnel(flag, undefined), saved: undefined });
  assert.deepEqual(pickTunnel({ kind: "ngrok" }, f), { pick: chooseTunnel({ kind: "ngrok" }, undefined), saved: undefined });
});

test("pickTunnel: no flag reads the file, and a bad file stops the start", () => {
  const f = tempFile();
  saveTunnel(f, { kind: "ngrok", domain: "a.ngrok-free.app" });
  assert.deepEqual(pickTunnel("saved", f), {
    pick: { choice: { kind: "ngrok", domain: "a.ngrok-free.app" }, from: "saved", save: undefined },
    saved: { kind: "ngrok", domain: "a.ngrok-free.app" },
  });
  fs.writeFileSync(f, "{");
  assert.throws(() => pickTunnel("saved", f), /not valid JSON/);
});

test("setupDoneLine: one start command, without the flag only when the hostname was saved", () => {
  assert.equal(setupDoneLine("g.example.com", true), "The next start uses this hostname. Start Snowgate with:\n  snowgate <folder>");
  assert.equal(setupDoneLine("g.example.com", false), "Start Snowgate with:\n  snowgate <folder> --cloudflare g.example.com");
});
