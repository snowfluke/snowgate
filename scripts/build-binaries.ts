// Builds one Snowgate program per system with Bun, packs each into the
// archive that `snowgate update` and the README download, and writes
// SHA256SUMS. Run: bun scripts/build-binaries.ts [os_arch ...]
// With no arguments it builds every target. Output: dist-bin/.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { archiveName, binaryName, type Platform } from "../src/cli/update.ts";

const TARGETS: ReadonlyArray<Platform & { bun: string }> = [
  { os: "darwin", arch: "arm64", bun: "bun-darwin-arm64" },
  { os: "darwin", arch: "amd64", bun: "bun-darwin-x64" },
  { os: "linux", arch: "amd64", bun: "bun-linux-x64" },
  { os: "linux", arch: "arm64", bun: "bun-linux-arm64" },
  { os: "windows", arch: "amd64", bun: "bun-windows-x64" },
];

const out = path.resolve("dist-bin");
const wanted = process.argv.slice(2);
const unknown = wanted.filter((w) => !TARGETS.some((t) => `${t.os}_${t.arch}` === w));
if (unknown.length > 0) {
  console.error(`Unknown target: ${unknown.join(", ")}. Known: ${TARGETS.map((t) => `${t.os}_${t.arch}`).join(", ")}`);
  process.exit(1);
}
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const sums: string[] = [];
for (const t of TARGETS) {
  if (wanted.length > 0 && !wanted.includes(`${t.os}_${t.arch}`)) continue;
  const dir = path.join(out, `${t.os}_${t.arch}`);
  const bin = path.join(dir, binaryName(t));
  execFileSync("bun", ["build", "src/cli/main.ts", "--compile", "--minify", `--target=${t.bun}`, "--outfile", bin], { stdio: "inherit" });
  const archive = path.join(out, archiveName(t));
  // The program sits at the archive's root, which is where `snowgate update` looks; the licence ships beside it.
  fs.copyFileSync("LICENSE", path.join(dir, "LICENSE"));
  if (t.os === "windows") execFileSync("zip", ["-q", "-j", archive, bin, path.join(dir, "LICENSE")]);
  else execFileSync("tar", ["-czf", archive, "-C", dir, binaryName(t), "LICENSE"]);
  sums.push(`${crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex")}  ${archiveName(t)}`);
}
fs.writeFileSync(path.join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
console.log(`Built ${sums.length} archives in ${out}`);
