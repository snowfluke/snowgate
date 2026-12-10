import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OutsideFolderError, resolveInFolder } from "../../src/snowgate/paths.ts";

function setup() {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-paths-")));
  const folder = path.join(parent, "proj");
  fs.mkdirSync(path.join(folder, "src"), { recursive: true });
  fs.writeFileSync(path.join(folder, "src", "a.ts"), "x");
  fs.mkdirSync(`${folder}-evil`);
  fs.writeFileSync(path.join(`${folder}-evil`, "a"), "x");
  fs.writeFileSync(path.join(parent, "secret.txt"), "s");
  fs.mkdirSync(path.join(parent, "outdir"));
  let symlinks = true;
  try {
    fs.symlinkSync(path.join(parent, "secret.txt"), path.join(folder, "link-out"));
    fs.symlinkSync(path.join(parent, "outdir"), path.join(folder, "dir-out"), "dir");
  } catch {
    symlinks = false; // Windows without Developer Mode
  }
  return { folder, parent, symlinks };
}

async function rejectsOutside(folder: string, p: string) {
  await assert.rejects(resolveInFolder(folder, p), (err: Error) => err instanceof OutsideFolderError && err.message.includes(folder), p);
}

test("inside paths in every form resolve to the same file", async () => {
  const { folder } = setup();
  const expected = path.join(folder, "src", "a.ts");
  assert.equal(await resolveInFolder(folder, "src/a.ts"), expected);
  assert.equal(await resolveInFolder(folder, "./src/a.ts"), expected);
  assert.equal(await resolveInFolder(folder, expected), expected);
  if (process.platform === "win32") assert.equal(await resolveInFolder(folder, "src\\a.ts"), expected);
});

test("outside paths are refused with the folder in the message", async () => {
  const { folder, symlinks } = setup();
  for (const p of ["../x", "/etc/hosts", "~/x", `${folder}-evil/a`]) await rejectsOutside(folder, p);
  if (symlinks) {
    await rejectsOutside(folder, "link-out");
    await rejectsOutside(folder, "dir-out/x");
  }
});

test("a file that does not exist yet resolves for write", async () => {
  const { folder } = setup();
  assert.equal(await resolveInFolder(folder, "new/dir/file.txt"), path.join(folder, "new", "dir", "file.txt"));
});
