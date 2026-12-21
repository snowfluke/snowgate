import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { voiceTable } from "../../src/cli/speakSession.ts";
import { suggestFile } from "../../src/cli/speechClient.ts";

test("a file name comes from the text, without tags, and never names a file that exists", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sgw-name-"));
  assert.equal(suggestFile("Welcome to my <laugh> project!", folder), "welcome-to-my-project.wav");
  assert.equal(suggestFile("Café: déjà vu", folder), "cafe-deja-vu.wav");
  assert.equal(suggestFile("こんにちは 世界", folder), "こんにちは-世界.wav");
  assert.equal(suggestFile("<gasp>", folder), "clip.wav");
  assert.equal(suggestFile("../../etc/passwd", folder), "etc-passwd.wav");
  assert.ok(suggestFile("many words ".repeat(50), folder).length <= 44);
  assert.equal(suggestFile("x".repeat(300), folder), "clip.wav");
  fs.writeFileSync(path.join(folder, "clip.wav"), "");
  fs.writeFileSync(path.join(folder, "clip-2.wav"), "");
  assert.equal(suggestFile("...", folder), "clip-3.wav");
});

test("the voice list fits the terminal, down to one column", () => {
  for (const width of [120, 80, 66, 40]) {
    const lines = voiceTable(width).split("\n");
    assert.ok(Math.max(...lines.map((l) => l.length)) < width, `width ${width}`);
  }
  assert.match(voiceTable(80), /Achernar \(soft\) +Achird \(friendly\)\n/);
});
