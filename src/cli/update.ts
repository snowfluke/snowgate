// snowgate update: replaces the downloaded program with the newest GitHub
// release, after checking the archive against the release's SHA256SUMS.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// GitHub redirects the old name, snowfluke/supergateway-gemini, here.
export const REPO = "snowfluke/snowgate";
const SUM_LINE = /^([0-9a-f]{64})\s+\*?(\S+)$/;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

export type Platform = { os: "darwin" | "linux" | "windows"; arch: "arm64" | "amd64" };
export type UpdateResult = { kind: "updated"; from: string; to: string } | { kind: "current"; version: string } | { kind: "error"; message: string };

export function currentPlatform(): Platform | undefined {
  const osName = process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "linux" : process.platform === "win32" ? "windows" : undefined;
  const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "amd64" : undefined;
  return osName && arch ? { os: osName, arch } : undefined;
}

// No version in the name, so releases/latest/download/<archive> always works.
export function archiveName(p: Platform): string {
  return `snowgate_${p.os}_${p.arch}.${p.os === "windows" ? "zip" : "tar.gz"}`;
}

export function binaryName(p: Platform): string {
  return p.os === "windows" ? "snowgate.exe" : "snowgate";
}

// On Windows, Git's GNU tar may come first on PATH; it cannot open .zip and
// reads C:\ as a remote host. Windows' own tar.exe does both.
function tarProgram(): string {
  if (process.platform !== "win32") return "tar";
  return path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
}

// SHA256SUMS lines: "<hex>  <file>", as sha256sum writes them.
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = SUM_LINE.exec(line.trim());
    if (m) sums.set(m[2]!, m[1]!);
  }
  return sums;
}

function isNewer(candidate: string, current: string): boolean {
  const a = VERSION.exec(candidate);
  const b = VERSION.exec(current);
  if (!a || !b) return candidate !== current;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(a[i]) - Number(b[i]);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

type Release = { tag_name: string; assets: Array<{ name: string; browser_download_url: string }> };

async function download(fetchFn: typeof fetch, url: string): Promise<Buffer> {
  const res = await fetchFn(url, { headers: { "user-agent": "snowgate-updater" } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

export async function runUpdate(opts: { fetch: typeof fetch; currentVersion: string; binaryPath: string; platform: Platform }): Promise<UpdateResult> {
  let release: Release;
  try {
    const res = await opts.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "snowgate-updater" },
    });
    if (!res.ok) return { kind: "error", message: `GitHub answered ${res.status} when asked for the latest release. Try again later.` };
    release = (await res.json()) as Release;
  } catch (err) {
    return { kind: "error", message: `Could not reach GitHub: ${(err as Error).message}` };
  }
  const latest = release.tag_name.replace(/^v/, "");
  if (!isNewer(latest, opts.currentVersion)) return { kind: "current", version: opts.currentVersion };

  const archive = archiveName(opts.platform);
  const archiveAsset = release.assets.find((a) => a.name === archive);
  const sumsAsset = release.assets.find((a) => a.name === "SHA256SUMS");
  if (!archiveAsset) return { kind: "error", message: `Release ${release.tag_name} has no ${archive} for this computer.` };
  if (!sumsAsset) return { kind: "error", message: `Release ${release.tag_name} has no SHA256SUMS, so the download cannot be checked.` };

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "snowgate-update-"));
  try {
    const [bytes, sumsText] = await Promise.all([download(opts.fetch, archiveAsset.browser_download_url), download(opts.fetch, sumsAsset.browser_download_url)]);
    const expected = parseSums(sumsText.toString("utf8")).get(archive);
    const actual = crypto.createHash("sha256").update(bytes).digest("hex");
    if (expected !== actual) return { kind: "error", message: `The checksum of ${archive} does not match SHA256SUMS, so nothing was changed.` };

    const archivePath = path.join(work, archive);
    fs.writeFileSync(archivePath, bytes);
    // The system tar: macOS, Linux and Windows 10 or later (tar.exe also opens .zip).
    const tar = spawnSync(tarProgram(), ["-xf", archivePath, "-C", work], { encoding: "utf8", windowsHide: true });
    if (tar.status !== 0) return { kind: "error", message: `Could not unpack ${archive}: ${tar.stderr || tar.error?.message}` };
    const extracted = path.join(work, binaryName(opts.platform));
    if (!fs.existsSync(extracted)) return { kind: "error", message: `${archive} does not contain ${binaryName(opts.platform)}.` };

    // Copy next to the old program first, so the last step is one rename on the same disk.
    const next = `${opts.binaryPath}.new`;
    fs.copyFileSync(extracted, next);
    fs.chmodSync(next, 0o755);
    if (opts.platform.os === "windows") {
      // Windows cannot replace a running .exe, but it can rename it.
      // main.ts deletes the .old file on the next start.
      const old = `${opts.binaryPath}.old`;
      fs.rmSync(old, { force: true });
      fs.renameSync(opts.binaryPath, old);
      try {
        fs.renameSync(next, opts.binaryPath);
      } catch (err) {
        // Put the running program back, so the person is never left without one.
        fs.renameSync(old, opts.binaryPath);
        fs.rmSync(next, { force: true });
        throw err;
      }
    } else {
      fs.renameSync(next, opts.binaryPath);
    }
    return { kind: "updated", from: opts.currentVersion, to: latest };
  } catch (err) {
    return { kind: "error", message: `The update failed: ${(err as Error).message}` };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
