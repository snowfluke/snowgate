import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { archiveName, parseSums, runUpdate, type Platform } from "../../src/cli/update.ts";

const linux: Platform = { os: "linux", arch: "amd64" };

// A fake GitHub: the latest-release JSON, one archive holding a "snowgate" file, and SHA256SUMS.
function fakeRelease(opts: { tag: string; content: string; badSum?: boolean; assets?: string[] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sgw-rel-"));
  fs.writeFileSync(path.join(dir, "snowgate"), opts.content);
  const archive = path.join(dir, archiveName(linux));
  execFileSync("tar", ["-czf", archive, "-C", dir, "snowgate"]);
  const bytes = fs.readFileSync(archive);
  const sum = opts.badSum ? "0".repeat(64) : crypto.createHash("sha256").update(bytes).digest("hex");
  const files: Record<string, Buffer> = { [archiveName(linux)]: bytes, SHA256SUMS: Buffer.from(`${sum}  ${archiveName(linux)}\n`) };
  const names = opts.assets ?? Object.keys(files);
  const fetchFn = (async (url: string | URL) => {
    const u = String(url);
    if (u.endsWith("/releases/latest")) {
      return Response.json({ tag_name: opts.tag, assets: names.map((name) => ({ name, browser_download_url: `https://dl.example/${name}` })) });
    }
    const name = u.split("/").pop()!;
    return files[name] ? new Response(files[name]) : new Response("missing", { status: 404 });
  }) as typeof fetch;
  return fetchFn;
}

function installedBinary(content: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-bin-")), "snowgate");
  fs.writeFileSync(file, content);
  return file;
}

test("archive names: tar.gz, and zip on Windows", () => {
  assert.equal(archiveName({ os: "windows", arch: "amd64" }), "snowgate_windows_amd64.zip");
  assert.equal(archiveName({ os: "darwin", arch: "arm64" }), "snowgate_darwin_arm64.tar.gz");
});

test("parseSums reads sha256sum lines", () => {
  const hex = "a".repeat(64);
  assert.deepEqual([...parseSums(`${hex}  snowgate_linux_amd64.tar.gz\n${hex} *b.zip\r\nnot a line\n`)], [
    ["snowgate_linux_amd64.tar.gz", hex],
    ["b.zip", hex],
  ]);
});

test("the same version, or an older one, is current", async () => {
  const bin = installedBinary("old");
  assert.deepEqual(await runUpdate({ fetch: fakeRelease({ tag: "v0.2.0", content: "new" }), currentVersion: "0.2.0", binaryPath: bin, platform: linux }), { kind: "current", version: "0.2.0" });
  assert.equal((await runUpdate({ fetch: fakeRelease({ tag: "v0.1.9", content: "new" }), currentVersion: "0.2.0", binaryPath: bin, platform: linux })).kind, "current");
  assert.equal(fs.readFileSync(bin, "utf8"), "old");
});

test("a newer version replaces the program", async () => {
  const bin = installedBinary("old");
  const r = await runUpdate({ fetch: fakeRelease({ tag: "v0.10.0", content: "new" }), currentVersion: "0.2.0", binaryPath: bin, platform: linux });
  assert.deepEqual(r, { kind: "updated", from: "0.2.0", to: "0.10.0" });
  assert.equal(fs.readFileSync(bin, "utf8"), "new");
  assert.equal(fs.existsSync(`${bin}.new`), false);
});

test("a checksum mismatch changes nothing", async () => {
  const bin = installedBinary("old");
  const r = await runUpdate({ fetch: fakeRelease({ tag: "v0.3.0", content: "new", badSum: true }), currentVersion: "0.2.0", binaryPath: bin, platform: linux });
  assert.equal(r.kind, "error");
  assert.match(r.kind === "error" ? r.message : "", /checksum/);
  assert.equal(fs.readFileSync(bin, "utf8"), "old");
});

test("a release without an archive for this computer says which one is missing", async () => {
  const bin = installedBinary("old");
  const r = await runUpdate({ fetch: fakeRelease({ tag: "v0.3.0", content: "new", assets: ["SHA256SUMS"] }), currentVersion: "0.2.0", binaryPath: bin, platform: linux });
  assert.equal(r.kind, "error");
  assert.match(r.kind === "error" ? r.message : "", /snowgate_linux_amd64\.tar\.gz/);
});
