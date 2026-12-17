import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StateFile } from "../../src/oauth/stateFile.ts";

function tempStatePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-state-"));
  return path.join(dir, "nested", "state.json");
}

const EMPTY = { clients: [], accessTokens: [], refreshTokens: [] };

test("load of a missing file → empty state; save writes 0600 in a 0700 directory", () => {
  const file = tempStatePath();
  const state = StateFile.load(file, "https://a.example");
  assert.deepEqual(state.get(), EMPTY);
  assert.equal(fs.existsSync(file), false);

  state.save({ ...EMPTY, refreshTokens: [{ hash: "h", clientId: "c", scopes: ["mcp"], resource: "r", lastUsedAt: 1, usedOnMcpAt: null }] });
  // Windows has no Unix modes; the user profile's ACL protects the file there.
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
  assert.equal(StateFile.load(file, "https://a.example").get().refreshTokens.length, 1);
});

test("two issuers keep separate sections", () => {
  const file = tempStatePath();
  const a = StateFile.load(file, "https://a.example");
  a.save({ ...EMPTY, refreshTokens: [{ hash: "h", clientId: "c", scopes: ["mcp"], resource: "r", lastUsedAt: 1, usedOnMcpAt: null }] });
  const b = StateFile.load(file, "https://b.example");
  assert.deepEqual(b.get(), EMPTY);
  b.save(EMPTY);
  assert.equal(StateFile.load(file, "https://a.example").get().refreshTokens.length, 1);
});

test("corrupt JSON → throws an error naming the path, and the file is unchanged", () => {
  const file = tempStatePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ not json");
  assert.throws(() => StateFile.load(file, "https://a.example"), (err: Error) => err.message.includes(file));
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json");
});

test("valid JSON with the wrong shape → throws an error naming the path", () => {
  const file = tempStatePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, issuers: { "https://a.example": { clients: "nope" } } }));
  assert.throws(() => StateFile.load(file, "https://a.example"), (err: Error) => err.message.includes(file));
});

test("deleting the file while running resets the grants", () => {
  const file = tempStatePath();
  const state = StateFile.load(file, "https://a.example");
  state.save({ ...EMPTY, refreshTokens: [{ hash: "h", clientId: "c", scopes: ["mcp"], resource: "r", lastUsedAt: 1, usedOnMcpAt: null }] });
  fs.rmSync(file);
  assert.deepEqual(state.get(), EMPTY);
});

test("an edit made while running is read back", () => {
  const file = tempStatePath();
  const state = StateFile.load(file, "https://a.example");
  state.save({ ...EMPTY, refreshTokens: [{ hash: "h", clientId: "c", scopes: ["mcp"], resource: "r", lastUsedAt: 1, usedOnMcpAt: null }] });
  const edited = JSON.parse(fs.readFileSync(file, "utf8"));
  edited.issuers["https://a.example"].refreshTokens = [];
  fs.writeFileSync(file, JSON.stringify(edited) + "\n");
  assert.deepEqual(state.get().refreshTokens, []);
});

test("a grant from a state file of 0.5.2 or earlier loads as used on /mcp", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-legacy-"));
  const file = path.join(dir, "state.json");
  const legacy = { hash: "h", clientId: "c", scopes: ["mcp"], resource: "r", lastUsedAt: 42 };
  fs.writeFileSync(file, JSON.stringify({ version: 1, issuers: { "https://x": { clients: [], accessTokens: [], refreshTokens: [legacy] } } }));
  assert.equal(StateFile.load(file, "https://x").get().refreshTokens[0]!.usedOnMcpAt, 42);
});
