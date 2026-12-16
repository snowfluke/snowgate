// glob and grep. Both see the project's files the way git does: tracked and
// untracked files, without what .gitignore excludes. Outside a git repo they
// walk the folder and skip .git and node_modules.
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "../deps.ts";
import { locate, resolveInFolder } from "../paths.ts";
import { failure, guarded, READ_ONLY, text } from "./result.ts";

const run = promisify(execFile);
const GLOB_MAX = 500;
const GREP_DEFAULT = 200;
const GREP_FILE_MAX_BYTES = 5 * 1024 * 1024;
const WALK_MAX_FILES = 100_000;
const SKIPPED_DIRS = new Set([".git", "node_modules"]);
// A file list stops after this long, well under the ~60 s that Gemini waits
// for a tool, so the tool can still answer with what it has. A folder that
// holds many projects outside git can take minutes to walk (issue #9).
export const LIST_TIME_LIMIT_MS = 20_000;

// partial says why the list is short, so the tool can tell Gemini instead of
// answering from part of the folder as if it were all of it.
export type FileList = { kind: "complete"; files: string[] } | { kind: "partial"; files: string[]; stoppedBy: "time" | "count" };
const REGEX_SPECIAL = /[.+^$()|[\]\\]/;
const RG_LINE = /^(\d+)([:-])(.*)$/;
const DOT_SLASH = /^\.\//;

export function findRg(): string | undefined {
  return spawnSync("rg", ["--version"], { encoding: "utf8" }).error ? undefined : "rg";
}

// *, ** (any depth), ? and {a,b}, matched against a path with / separators.
export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end === -1) out += "\\{";
      else {
        out += `(?:${glob.slice(i + 1, end).split(",").map((part) => part.replace(/[.+^$()|[\]\\*?]/g, "\\$&")).join("|")})`;
        i = end;
      }
    } else out += REGEX_SPECIAL.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`^${out}$`);
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

async function isGitRepo(folder: string): Promise<boolean> {
  try {
    await run("git", ["rev-parse", "--is-inside-work-tree"], { cwd: folder });
    return true;
  } catch {
    return false; // not a repo, or git is not installed: walk the folder instead
  }
}

// Files under `under` (absolute), as paths relative to the folder with / separators.
export async function listProjectFiles(folder: string, under: string, timeLimitMs = LIST_TIME_LIMIT_MS): Promise<FileList> {
  const relUnder = toPosix(path.relative(folder, under));
  if (await isGitRepo(folder)) {
    let stdout: string;
    try {
      ({ stdout } = await run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", relUnder || "."], {
        cwd: folder,
        maxBuffer: 64 * 1024 * 1024,
        timeout: timeLimitMs,
      }));
    } catch (err) {
      if ((err as { killed?: boolean }).killed) return { kind: "partial", files: [], stoppedBy: "time" };
      throw err;
    }
    // --cached also lists files deleted from the work tree.
    return { kind: "complete", files: stdout.split("\0").filter((p) => p !== "" && fs.existsSync(path.join(folder, p))) };
  }
  const deadline = Date.now() + timeLimitMs;
  const files: string[] = [];
  let stoppedBy: "time" | "count" | undefined;
  async function walk(dir: string): Promise<void> {
    if (Date.now() >= deadline) {
      stoppedBy = "time";
      return;
    }
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (stoppedBy) return;
      if (files.length >= WALK_MAX_FILES) {
        stoppedBy = "count";
        return;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) await walk(full);
      } else if (entry.isFile()) files.push(toPosix(path.relative(folder, full)));
    }
  }
  await walk(under);
  return stoppedBy ? { kind: "partial", files, stoppedBy } : { kind: "complete", files };
}

// The line a tool adds when its file list stopped early; empty when it did not.
export function partialNote(list: FileList): string {
  if (list.kind === "complete") return "";
  const n = list.files.length;
  const why = list.stoppedBy === "time" ? "the folder is too large to list in time" : `it has more than ${WALK_MAX_FILES.toLocaleString("en-US")} files`;
  return `(The file list stopped after ${n} ${n === 1 ? "file" : "files"}, because ${why}. Give a smaller path to see the rest.)`;
}

async function globTool(deps: SnowgateDeps, input: { pattern: string; path?: string }): Promise<CallToolResult> {
  const base = await resolveInFolder(deps.folder, input.path ?? ".");
  const relBase = toPosix(path.relative(deps.folder, base));
  const matcher = globToRegExp(input.pattern);
  const list = await listProjectFiles(deps.folder, base);
  const note = partialNote(list);
  const files = list.files.filter((f) => matcher.test(relBase ? f.slice(relBase.length + 1) : f));
  if (files.length === 0) return text(`No files match ${input.pattern}.${note ? `\n${note}` : ""}`);
  const withTimes = await Promise.all(files.map(async (f) => ({ f, t: (await fs.promises.stat(path.join(deps.folder, f))).mtimeMs })));
  withTimes.sort((a, b) => b.t - a.t || a.f.localeCompare(b.f));
  const shown = withTimes.slice(0, GLOB_MAX).map((x) => x.f);
  const more = files.length - shown.length;
  return text(`${shown.join("\n")}${more > 0 ? `\n(${more} more; narrow the pattern or the path)` : ""}${note ? `\n${note}` : ""}`);
}

type GrepInput = { pattern: string; path?: string; glob?: string; ignore_case?: boolean; context?: number; max_results?: number };
type GrepLine = { file: string; line: number; match: boolean; text: string };

async function grepWithRg(rg: string, deps: SnowgateDeps, base: string, input: GrepInput): Promise<GrepLine[] | CallToolResult> {
  // --hidden: search dotfiles such as .github/ and .env.example, as the JS search does.
  const args = ["--line-number", "--no-heading", "--color=never", "--null", "--sort=path", "--max-columns=500", "--hidden", "--glob", "!.git"];
  if (input.ignore_case) args.push("--ignore-case");
  if (input.context) args.push("--context", String(input.context));
  if (input.glob) args.push("--glob", input.glob);
  args.push("-e", input.pattern);
  // Always name a path: without one, rg reads stdin, which execFile leaves open.
  args.push("--", toPosix(path.relative(deps.folder, base)) || ".");
  try {
    const { stdout } = await run(rg, args, { cwd: deps.folder, maxBuffer: 64 * 1024 * 1024 });
    return parseRg(stdout);
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    if (e.code === 1) return []; // rg: no match
    return failure(`grep failed: ${(e.stderr ?? String(err)).trim()}`);
  }
}

function parseRg(stdout: string): GrepLine[] {
  const out: GrepLine[] = [];
  for (const raw of stdout.split("\n")) {
    const nul = raw.indexOf("\0");
    if (nul === -1) continue; // "--" group separators
    const m = RG_LINE.exec(raw.slice(nul + 1));
    if (!m) continue;
    out.push({ file: raw.slice(0, nul).replace(DOT_SLASH, ""), line: Number(m[1]), match: m[2] === ":", text: m[3]! });
  }
  return out;
}

// note says when the file list stopped early, so the result can say so.
async function grepWithJs(deps: SnowgateDeps, base: string, input: GrepInput): Promise<{ lines: GrepLine[]; note: string } | CallToolResult> {
  let regex: RegExp;
  try {
    regex = new RegExp(input.pattern, input.ignore_case ? "i" : "");
  } catch (err) {
    return failure(`The pattern is not a valid regular expression: ${(err as Error).message}`);
  }
  const fileGlob = input.glob ? globToRegExp(input.glob) : undefined;
  const list = await listProjectFiles(deps.folder, base);
  const files = list.files.filter((f) => !fileGlob || fileGlob.test(f)).sort();
  const context = input.context ?? 0;
  const out: GrepLine[] = [];
  for (const file of files) {
    const full = path.join(deps.folder, file);
    // A tracked symlink can lead outside the folder; read_file refuses those, so grep does too.
    if (!locate(deps.folder, full).inside) continue;
    const stat = await fs.promises.stat(full);
    if (stat.size > GREP_FILE_MAX_BYTES) continue;
    const content = await fs.promises.readFile(full);
    if (content.subarray(0, 8192).includes(0)) continue; // binary
    const lines = content.toString("utf8").split(/\r?\n/);
    const keep = new Map<number, boolean>();
    lines.forEach((l, i) => {
      if (!regex.test(l)) return;
      for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) if (!keep.get(j)) keep.set(j, j === i);
      keep.set(i, true);
    });
    for (const i of [...keep.keys()].sort((a, b) => a - b)) out.push({ file, line: i + 1, match: keep.get(i)!, text: lines[i]! });
  }
  return { lines: out, note: partialNote(list) };
}

async function grepTool(deps: SnowgateDeps, input: GrepInput): Promise<CallToolResult> {
  const base = await resolveInFolder(deps.folder, input.path ?? ".");
  // ripgrep reads the folder itself and has no file-list limit, so only the built-in search can stop early.
  const searched = deps.rg ? await grepWithRg(deps.rg, deps, base, input) : await grepWithJs(deps, base, input);
  if ("content" in searched) return searched;
  const { lines: found, note } = Array.isArray(searched) ? { lines: searched, note: "" } : searched;
  const max = input.max_results ?? GREP_DEFAULT;
  const shown: string[] = [];
  let matches = 0;
  let hidden = 0;
  for (const l of found) {
    if (l.match) matches++;
    if (matches > max) {
      if (l.match) hidden++;
      continue;
    }
    shown.push(`${l.file}${l.match ? ":" : "-"}${l.line}${l.match ? ":" : "-"} ${l.text}`);
  }
  if (shown.length === 0) return text(`No match for ${input.pattern}.${note ? `\n${note}` : ""}`);
  return text(`${shown.join("\n")}${hidden > 0 ? `\n(${hidden} more; narrow with path or glob)` : ""}${note ? `\n${note}` : ""}`);
}

export function registerSearchTools(server: McpServer, deps: SnowgateDeps): void {
  server.registerTool(
    "glob",
    {
      description: `Find files by name pattern, such as **/*.ts. Newest first, at most ${GLOB_MAX}. Files ignored by .gitignore are left out.`,
      inputSchema: { pattern: z.string(), path: z.string().optional().describe("Folder to search in; default is the shared folder") },
      annotations: READ_ONLY,
    },
    (input) => guarded(deps, "glob", input.pattern, () => globTool(deps, input)),
  );
  server.registerTool(
    "grep",
    {
      description: `Search file contents with a regular expression. Returns path:line: text, at most ${GREP_DEFAULT} matches by default. Files ignored by .gitignore are left out.`,
      inputSchema: {
        pattern: z.string(),
        path: z.string().optional(),
        glob: z.string().optional().describe("Only files whose path matches this glob, such as src/**/*.ts"),
        ignore_case: z.boolean().optional(),
        context: z.number().int().min(0).max(5).optional().describe("Lines of context around each match, 0 to 5"),
        max_results: z.number().int().min(1).optional(),
      },
      annotations: READ_ONLY,
    },
    (input) => guarded(deps, "grep", input.pattern, () => grepTool(deps, input)),
  );
}
