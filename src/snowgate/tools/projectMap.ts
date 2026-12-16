// project_map: the folder's files with their sizes and the names each one
// exports, in one call. Gemini can then read the few files a task needs
// instead of all of them, which keeps a turn under Gemini's limits.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "../deps.ts";
import { locate, resolveInFolder } from "../paths.ts";
import { guarded, READ_ONLY, text } from "./result.ts";
import { listProjectFiles, partialNote } from "./search.ts";

export const MAP_MAX_CHARS = 20_000;
const SYMBOL_READ_MAX_BYTES = 256 * 1024;
const SYMBOLS_PER_FILE = 8;

// Patterns with the g flag are only used with matchAll.
const JS_DECL = /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|type|interface|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/gm;
const JS_LIST = /^\s*export\s*(?:type\s*)?\{([^}]*)\}/gm;
const PY_DECL = /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/gm;
const GO_DECL = /^(?:func\s+(?:\([^)]*\)\s*)?|type\s+)([A-Z]\w*)/gm;
const RS_DECL = /^\s*pub\s+(?:async\s+)?(?:fn|struct|enum|trait|type|const|mod)\s+([A-Za-z_]\w*)/gm;
const MD_HEADING = /^#{1,2}\s+(.+?)\s*#*$/gm;
const LIST_NAME = /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/;

const JS_EXT = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

// The names a file offers to other files: what Gemini needs to decide whether to read it.
export function extractSymbols(file: string, content: string): string[] {
  const ext = path.extname(file).toLowerCase();
  const names: string[] = [];
  if (JS_EXT.has(ext)) {
    for (const m of content.matchAll(JS_DECL)) names.push(m[1]!);
    for (const m of content.matchAll(JS_LIST)) {
      for (const part of m[1]!.split(",")) {
        const n = LIST_NAME.exec(part.trim());
        if (n) names.push(n[2] ?? n[1]!);
      }
    }
  } else if (ext === ".py") {
    for (const m of content.matchAll(PY_DECL)) if (!m[1]!.startsWith("_")) names.push(m[1]!);
  } else if (ext === ".go") {
    for (const m of content.matchAll(GO_DECL)) names.push(m[1]!);
  } else if (ext === ".rs") {
    for (const m of content.matchAll(RS_DECL)) names.push(m[1]!);
  } else if (ext === ".md" || ext === ".mdx") {
    for (const m of content.matchAll(MD_HEADING)) names.push(m[1]!);
  }
  return [...new Set(names)];
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function fileLine(folder: string, rel: string): Promise<string> {
  const full = path.join(folder, rel);
  const stat = await fs.promises.stat(full);
  let symbols: string[] = [];
  if (stat.size <= SYMBOL_READ_MAX_BYTES) {
    const buf = await fs.promises.readFile(full);
    if (!buf.subarray(0, 8192).includes(0)) symbols = extractSymbols(rel, buf.toString("utf8"));
  }
  const shown = symbols.slice(0, SYMBOLS_PER_FILE).join(", ");
  const more = symbols.length > SYMBOLS_PER_FILE ? ` (+${symbols.length - SYMBOLS_PER_FILE})` : "";
  return `  ${path.posix.basename(rel)}  ${formatSize(stat.size)}${shown ? `  ${shown}${more}` : ""}`;
}

// The outline of one file, for read_file when the reading budget is spent.
export async function fileOutline(folder: string, rel: string, full: string): Promise<string> {
  const stat = await fs.promises.stat(full);
  if (stat.size > SYMBOL_READ_MAX_BYTES) return `${rel}: ${formatSize(stat.size)}`;
  const symbols = extractSymbols(rel, await fs.promises.readFile(full, "utf8"));
  return `${rel}: ${formatSize(stat.size)}${symbols.length > 0 ? `; it exports ${symbols.join(", ")}` : ""}`;
}

export async function buildProjectMap(folder: string, base: string): Promise<string> {
  // A tracked symlink can lead outside the folder; read_file refuses those, so the map skips them.
  const listed = await listProjectFiles(folder, base);
  const note = partialNote(listed);
  const files = listed.files.filter((f) => locate(folder, path.join(folder, f)).inside).sort();
  if (files.length === 0) return note || "No files here.";
  const byDir = new Map<string, string[]>();
  for (const f of files) {
    const dir = path.posix.dirname(f);
    byDir.set(dir, [...(byDir.get(dir) ?? []), f]);
  }
  const out: string[] = [];
  let length = 0;
  let shownFiles = 0;
  let full = false;
  for (const [dir, list] of byDir) {
    const header = `${dir === "." ? "./" : `${dir}/`}  (${list.length} ${list.length === 1 ? "file" : "files"})`;
    if (length + header.length > MAP_MAX_CHARS) break;
    out.push(header);
    length += header.length + 1;
    for (const f of list) {
      const line = await fileLine(folder, f);
      if (length + line.length > MAP_MAX_CHARS) {
        full = true;
        break;
      }
      out.push(line);
      length += line.length + 1;
      shownFiles++;
    }
    if (full) break;
  }
  if (shownFiles < files.length) out.push(`(${files.length - shownFiles} more files; call project_map with a path to see one folder)`);
  if (note) out.push(note);
  return out.join("\n");
}

export function registerProjectMapTool(server: McpServer, deps: SnowgateDeps): void {
  server.registerTool(
    "project_map",
    {
      description:
        "Map the project: every file, grouped by folder, with its size and the names it exports (functions, classes, components, headings). Call this before reading many files, then read only the files the task needs. Files ignored by git are left out.",
      inputSchema: { path: z.string().optional().describe("A folder inside the shared folder; default is the whole folder") },
      annotations: READ_ONLY,
    },
    (input) =>
      guarded(deps, "project_map", input.path ?? ".", async (): Promise<CallToolResult> => {
        const base = await resolveInFolder(deps.folder, input.path ?? ".");
        return text(await buildProjectMap(deps.folder, base));
      }),
  );
}
