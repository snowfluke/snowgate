// Files that hold tokens or the person's notes: readable by the owner only,
// and replaced in one step, so a crash mid-write never leaves half a file.
import fs from "node:fs";
import path from "node:path";

export function writePrivateFile(filePath: string, text: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { mode: 0o600 });
  fs.renameSync(temp, filePath);
}
