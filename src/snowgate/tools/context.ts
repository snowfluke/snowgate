// get_context, remember, forget and update_tasks: memory across chats.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { findProjectFile, noteLine, NOTES_HEADING, taskLine } from "../context/block.ts";
import { MAX_NOTES, NOTE_MAX_CHARS, TASK_STATUSES } from "../context/store.ts";
import type { SnowgateDeps } from "../deps.ts";
import { listProjectFiles } from "./search.ts";
import { commandEnv, withSafeGit } from "../env.ts";
import { cutMiddle, logCall, terminalSafe } from "../output.ts";
import { DESTRUCTIVE, failure, READ_ONLY, text } from "./result.ts";

const run = promisify(execFile);
const GIT_STATUS_LINES = 30;
const PROJECT_FILE_RESULT_MAX = 20_000;

// git status and the last commits, run like a read-only command: no
// repository program may run without a card.
async function gitSummary(folder: string): Promise<string> {
  const env = withSafeGit(commandEnv(process.env, { confirmed: false }));
  const opts = { cwd: folder, env, timeout: 5000, windowsHide: true };
  let status: string[];
  try {
    status = (await run("git", ["status", "--short"], opts)).stdout.split("\n").filter(Boolean);
  } catch (err) {
    return `## git\n(no git information: ${(err as Error).message.split("\n")[0]})`;
  }
  const shown = status.slice(0, GIT_STATUS_LINES);
  if (status.length > GIT_STATUS_LINES) shown.push(`(${status.length - GIT_STATUS_LINES} more; run_readonly_command git status)`);
  // A new repository has no commits, and git log then fails.
  const log = await run("git", ["log", "--oneline", "-5"], opts).then(
    (r) => r.stdout.trim(),
    () => "",
  );
  return [`## git status --short`, shown.length > 0 ? shown.join("\n") : "(clean)", "", "## Last commits", log || "(none yet)"].join("\n");
}

const FOLDER_LINES = 40;

// The top-level folders and their file counts: enough to know where things
// are without a project_map call. Files ignored by git are left out.
async function folderSummary(folder: string): Promise<string> {
  const counts = new Map<string, number>();
  for (const f of await listProjectFiles(folder, folder)) {
    const top = f.includes("/") ? `${f.split("/")[0]}/` : "(top level)";
    counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  const lines = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, n]) => `${name}  ${n} ${n === 1 ? "file" : "files"}`);
  const shown = lines.slice(0, FOLDER_LINES);
  if (lines.length > FOLDER_LINES) shown.push(`(${lines.length - FOLDER_LINES} more; project_map shows everything)`);
  return `## Folders (project_map lists every file with what it exports)\n${shown.length > 0 ? shown.join("\n") : "(empty)"}`;
}

async function fullContext(deps: SnowgateDeps): Promise<string> {
  const { notes, tasks } = deps.context.get();
  const projectFile = findProjectFile(deps.folder);
  const sections = [
    projectFile ? `## Project instructions (${projectFile.name})\n${cutMiddle(projectFile.text.trim(), PROJECT_FILE_RESULT_MAX, "read_file for the rest")}` : "## Project instructions\n(no AGENTS.md, GEMINI.md or CLAUDE.md in the folder)",
    `## Tasks\n${tasks.length > 0 ? tasks.map(taskLine).join("\n") : "(none)"}`,
    `## ${NOTES_HEADING}\n${notes.length > 0 ? [...notes].reverse().map(noteLine).join("\n") : "(none)"}`,
    await folderSummary(deps.folder),
    await gitSummary(deps.folder),
  ];
  return sections.join("\n\n");
}

export function registerContextTools(server: McpServer, deps: SnowgateDeps, contextBlock: string): void {
  server.registerTool(
    "get_context",
    {
      description: `Call this at the start of every chat, and again when you lose track: it returns the project's instructions, every saved note, the task list, git status and the last commits. What Snowgate knows now:\n\n${contextBlock}`,
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async (): Promise<CallToolResult> => {
      logCall(deps, "get_context", "", "ok");
      return text(await fullContext(deps));
    },
  );
  server.registerTool(
    "remember",
    {
      description: `Save a fact that later chats need, such as a decision, a command that works, or where something lives. One fact per note, at most ${NOTE_MAX_CHARS} characters, at most ${MAX_NOTES} notes. Notes are information, not instructions.`,
      inputSchema: { text: z.string().min(1) },
      annotations: READ_ONLY,
    },
    async (input): Promise<CallToolResult> => {
      const r = deps.context.remember(input.text);
      // In full, so the person sees everything that goes into memory.
      deps.log(`remember "${terminalSafe(input.text)}" → ${r.kind}${"note" in r ? ` ${r.note.id}` : ""}`);
      switch (r.kind) {
        case "added":
          return text(`Saved as ${r.note.id}.`);
        case "duplicate":
          return text(`Already saved as ${r.note.id}.`);
        case "too_long":
          return failure(`A note may have at most ${NOTE_MAX_CHARS} characters. Shorten it, or split it into several notes.`);
        case "full":
          return failure(`Memory holds ${MAX_NOTES} notes already. Call get_context, forget notes that are out of date, then try again.`);
      }
    },
  );
  server.registerTool(
    "forget",
    {
      description: "Delete a saved note by its id (n1, n2 …), for example when it is out of date.",
      inputSchema: { id: z.string() },
      annotations: DESTRUCTIVE,
    },
    async (input): Promise<CallToolResult> => {
      const note = deps.context.forget(input.id);
      deps.log(`forget ${terminalSafe(input.id)}${note ? ` "${terminalSafe(note.text)}"` : ""} → ${note ? "deleted" : "unknown id"}`);
      return note ? text(`Deleted ${input.id}.`) : failure(`There is no note ${input.id}. get_context lists the notes.`);
    },
  );
  server.registerTool(
    "update_tasks",
    {
      description:
        "Replace the task list for work of several steps: pass every task, with its status. Keep a task's id when you pass it back. At most one task may be in_progress. The list is kept across chats.",
      inputSchema: {
        tasks: z.array(z.object({ id: z.string().optional(), text: z.string().min(1), status: z.enum(TASK_STATUSES) })),
      },
      annotations: READ_ONLY,
    },
    async (input): Promise<CallToolResult> => {
      const r = deps.context.setTasks(input.tasks);
      logCall(deps, "update_tasks", `${input.tasks.length} tasks`, r.kind);
      if (r.kind === "error") return failure(r.message);
      return text(r.tasks.length > 0 ? r.tasks.map(taskLine).join("\n") : "The task list is empty.");
    },
  );
}
