// read_file, list_directory, write_file, edit_file: the file tools, in the
// shape coding harnesses use (numbered reads, exact-text edits).
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "../deps.ts";
import { isGitInternal } from "../guard/rules.ts";
import { fileOutline } from "./projectMap.ts";
import { resolveInFolder } from "../paths.ts";
import { terminalSafe } from "../output.ts";
import { REPEAT_LIMIT, REPEAT_WINDOW_MS, repeatNote } from "../repeatWrites.ts";
import { DESTRUCTIVE, failure, guarded, READ_ONLY, text } from "./result.ts";

export const READ_DEFAULT_LIMIT = 2000;
const LINE_MAX_CHARS = 2000;
const LIST_MAX_ENTRIES = 1000;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const NOT_ENTERED = new Set([".git", "node_modules"]);
const CRLF = /\r\n/g;
const TRAILING_CR = /\r$/;

const IMAGE_SIGNATURES: Array<{ mime: string; bytes: number[]; offset?: number }> = [
  { mime: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { mime: "image/gif", bytes: [0x47, 0x49, 0x46, 0x38] },
  { mime: "image/webp", bytes: [0x57, 0x45, 0x42, 0x50], offset: 8 },
];

function sniff(head: Buffer): { kind: "image"; mime: string } | { kind: "binary" } | { kind: "text" } {
  for (const sig of IMAGE_SIGNATURES) {
    const at = sig.offset ?? 0;
    if (sig.bytes.every((b, i) => head[at + i] === b)) return { kind: "image", mime: sig.mime };
  }
  return head.includes(0) ? { kind: "binary" } : { kind: "text" };
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

async function readFile(deps: SnowgateDeps, input: { path: string; offset?: number; limit?: number }): Promise<CallToolResult> {
  const file = await resolveInFolder(deps.folder, input.path);
  if (deps.budget.overHard()) {
    return text(
      `Snowgate did not return ${input.path}: this turn has read about ${Math.round(deps.budget.used() / 1000)},000 characters, more than one Gemini turn can hold. Here is its outline instead.\n${await fileOutline(deps.folder, input.path, file)}\nAnswer the user now, and read the file in the next message.`,
    );
  }
  const stat = await fs.promises.stat(file);
  if (stat.isDirectory()) return failure(`${input.path} is a folder; use list_directory.`);
  const handle = await fs.promises.open(file, "r");
  const head = Buffer.alloc(8192);
  let bytesRead: number;
  try {
    ({ bytesRead } = await handle.read(head, 0, head.length, 0));
  } finally {
    await handle.close();
  }
  const kind = sniff(head.subarray(0, bytesRead));
  if (kind.kind === "image") {
    if (stat.size > IMAGE_MAX_BYTES) return failure(`${input.path} is an image of ${formatSize(stat.size)}, over the 10 MB limit.`);
    return { content: [{ type: "image", data: (await fs.promises.readFile(file)).toString("base64"), mimeType: kind.mime }] };
  }
  if (kind.kind === "binary") return failure(`${input.path} is a binary file of ${formatSize(stat.size)} (${stat.size} bytes), so it is not shown.`);

  // Streams line by line, so a huge file costs only the lines returned.
  const offset = Math.max(1, input.offset ?? 1);
  const limit = Math.max(1, input.limit ?? READ_DEFAULT_LIMIT);
  const lines: string[] = [];
  let lineNo = 0;
  let more = false;
  // Stopping early must close the file: on Windows an open file cannot be edited or deleted.
  const stream = fs.createReadStream(file, "utf8");
  const reader = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const raw of reader) {
      lineNo++;
      if (lineNo < offset) continue;
      if (lines.length === limit) {
        more = true;
        break;
      }
      const line = raw.replace(TRAILING_CR, "");
      const shown = line.length > LINE_MAX_CHARS ? `${line.slice(0, LINE_MAX_CHARS)}… [line cut at ${LINE_MAX_CHARS} characters]` : line;
      lines.push(`${lineNo}\t${shown}`);
    }
  } finally {
    reader.close();
    stream.destroy();
  }
  if (lines.length === 0) return text(lineNo === 0 ? `${input.path} is empty.` : `${input.path} has ${lineNo} lines; offset ${offset} is past the end.`);
  const next = offset + lines.length;
  return text(`${lines.join("\n")}${more ? `\n(more lines follow; read more with offset=${next})` : ""}`);
}

async function listDirectory(deps: SnowgateDeps, input: { path?: string; depth?: number }): Promise<CallToolResult> {
  const start = await resolveInFolder(deps.folder, input.path ?? ".");
  const depth = Math.min(5, Math.max(1, input.depth ?? 1));
  const out: string[] = [];
  let truncated = false;
  async function walk(dir: string, prefix: string, level: number): Promise<void> {
    const entries = (await fs.promises.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= LIST_MAX_ENTRIES) {
        truncated = true;
        return;
      }
      const rel = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        out.push(`${rel}/`);
        if (level < depth && !NOT_ENTERED.has(entry.name)) await walk(path.join(dir, entry.name), `${rel}/`, level + 1);
      } else {
        out.push(entry.isSymbolicLink() ? `${rel} (symlink)` : rel);
      }
    }
  }
  await walk(start, "", 1);
  if (out.length === 0) return text(`${input.path ?? "."} is empty.`);
  return text(`${out.join("\n")}${truncated ? `\n(stopped at ${LIST_MAX_ENTRIES} entries; list a subfolder or use glob)` : ""}`);
}

function lineCount(content: string): number {
  if (content === "") return 0;
  return content.endsWith("\n") ? content.split("\n").length - 1 : content.split("\n").length;
}

const GIT_HOOK_REFUSAL =
  "BLOCKED: this file is inside .git (or is a .git file), and changing it can make later git commands run programs. Change it with run_command instead, which asks the user to approve it.";

async function writeFile(deps: SnowgateDeps, input: { path: string; content: string }): Promise<CallToolResult> {
  const file = await resolveInFolder(deps.folder, input.path);
  if (isGitInternal(fs.realpathSync.native(deps.folder), file)) return failure(GIT_HOOK_REFUSAL);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, input.content);
  const n = lineCount(input.content);
  const wrote = `Wrote ${n} ${n === 1 ? "line" : "lines"} to ${input.path}.`;
  const count = deps.writes.record(file);
  if (count < REPEAT_LIMIT) return text(wrote);
  // The terminal showed only "ok" while Gemini looped, so it says so too.
  deps.log(`${terminalSafe(input.path)} written ${count} times in ${REPEAT_WINDOW_MS / 60_000} minutes: Gemini may be stuck`);
  return text(`${wrote}\n\n${repeatNote(input.path, count)}`);
}

type Edit = { old_text: string; new_text: string; replace_all?: boolean };

function countOf(haystack: string, needle: string): number {
  let count = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) count++;
  return count;
}

function shortDiff(oldText: string, newText: string): string {
  const cap = (s: string, sign: string) =>
    s
      .split("\n")
      .slice(0, 20)
      .map((l) => `${sign} ${l}`)
      .join("\n");
  return `${cap(oldText, "-")}\n${cap(newText, "+")}`;
}

async function editFile(deps: SnowgateDeps, input: { path: string; edits: Edit[] }): Promise<CallToolResult> {
  const file = await resolveInFolder(deps.folder, input.path);
  if (isGitInternal(fs.realpathSync.native(deps.folder), file)) return failure(GIT_HOOK_REFUSAL);
  const original = await fs.promises.readFile(file, "utf8");
  // Gemini sends \n; a Windows file may use \r\n. Match on \n, write back as found.
  const crlf = original.includes("\r\n");
  let work = crlf ? original.replace(CRLF, "\n") : original;
  const diffs: string[] = [];
  for (const [i, edit] of input.edits.entries()) {
    const oldText = edit.old_text.replace(CRLF, "\n");
    const newText = edit.new_text.replace(CRLF, "\n");
    if (oldText === "") return failure(`Edit ${i + 1}: old_text is empty. Use write_file to create a file.`);
    const count = countOf(work, oldText);
    if (count === 0) return failure(`Edit ${i + 1}: old_text was not found in ${input.path}. Nothing was changed. Read the file again and copy the text exactly.`);
    if (count > 1 && !edit.replace_all) {
      return failure(`Edit ${i + 1}: old_text matches ${count} times in ${input.path}. Nothing was changed. Add surrounding lines to make it unique, or set replace_all.`);
    }
    work = edit.replace_all ? work.split(oldText).join(newText) : work.replace(oldText, () => newText);
    diffs.push(shortDiff(oldText, newText));
  }
  await fs.promises.writeFile(file, crlf ? work.replaceAll("\n", "\r\n") : work);
  return text(`Edited ${input.path} (${input.edits.length} ${input.edits.length === 1 ? "edit" : "edits"}):\n${diffs.join("\n")}`);
}

export function registerFileTools(server: McpServer, deps: SnowgateDeps): void {
  server.registerTool(
    "read_file",
    {
      description: `Read a text file in the shared folder, with line numbers. Returns up to ${READ_DEFAULT_LIMIT} lines; use offset and limit for more. Images (PNG, JPEG, GIF, WebP) come back as images. Read a file before you edit it.`,
      inputSchema: {
        path: z.string().describe("Path relative to the shared folder"),
        offset: z.number().int().min(1).optional().describe("First line to return, counting from 1"),
        limit: z.number().int().min(1).optional().describe(`Number of lines, default ${READ_DEFAULT_LIMIT}`),
      },
      annotations: READ_ONLY,
    },
    (input) => guarded(deps, "read_file", input.path, () => readFile(deps, input)),
  );
  server.registerTool(
    "list_directory",
    {
      description: "List files and folders. Folders end with /. node_modules and .git are listed but not entered.",
      inputSchema: {
        path: z.string().optional().describe("Folder relative to the shared folder; default is the shared folder"),
        depth: z.number().int().min(1).max(5).optional().describe("How many levels to list, 1 to 5; default 1"),
      },
      annotations: READ_ONLY,
    },
    (input) => guarded(deps, "list_directory", input.path ?? ".", () => listDirectory(deps, input)),
  );
  server.registerTool(
    "write_file",
    {
      description:
        "Create a file or replace its whole content, for text only. Creates parent folders. For changes to an existing file, use edit_file. Do not send images, archives or other binary files as base64 text, in one call or in parts: the copy breaks. To get such a file, write a script that makes it on this computer, or ask the user to download it into the folder.",
      inputSchema: { path: z.string(), content: z.string() },
      annotations: DESTRUCTIVE,
    },
    (input) => guarded(deps, "write_file", input.path, () => writeFile(deps, input)),
  );
  server.registerTool(
    "edit_file",
    {
      description:
        "Replace exact text in a file. Each old_text must match exactly once (or set replace_all). All edits apply, or none do. Copy old_text exactly from read_file output, without the line numbers.",
      inputSchema: {
        path: z.string(),
        edits: z
          .array(z.object({ old_text: z.string(), new_text: z.string(), replace_all: z.boolean().optional() }))
          .min(1),
      },
      annotations: DESTRUCTIVE,
    },
    (input) => guarded(deps, "edit_file", input.path, () => editFile(deps, input)),
  );
}
