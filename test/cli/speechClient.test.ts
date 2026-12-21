import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { voiceTable } from "../../src/cli/speakSession.ts";
import { parseDialog, suggestFile } from "../../src/cli/speechClient.ts";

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

test("a dialog script: voice, optional style and text on each line", () => {
  const script = "\uFEFF# scene one\r\nPuck [shy, quiet]: Oh.\r\n\r\nKore: Time: 10:30, <laugh> right?\nPuck []: Yes.\n";
  assert.deepEqual(parseDialog(script), [
    { voice: "Puck", style: "shy, quiet", text: "Oh." },
    { voice: "Kore", text: "Time: 10:30, <laugh> right?" },
    { voice: "Puck", text: "Yes." },
  ]);
  // The same voice in another case is not a third one.
  assert.equal(parseDialog("Puck: a\npuck: b\nKore: c").length, 3);
  assert.throws(() => parseDialog("Puck: a\nHello there"), /Line 2 .*It says: Hello there/);
  assert.throws(() => parseDialog("Puck: a\nKore: b\nLeda: c"), /Line 3 .*third voice \(Puck, Kore, Leda\)/);
  assert.throws(() => parseDialog("# only a comment\n"), /no lines/);
});
