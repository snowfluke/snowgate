// Memory across chats: notes and a task list per project, kept outside the
// project in ~/.snowgate/projects/<project id>/context.json (the user chose
// "outside the repo"). Gemini forgets everything between chats; this is what
// it gets back.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { writePrivateFile } from "../../privateFile.ts";

export const MAX_NOTES = 50;
export const NOTE_MAX_CHARS = 500;
export const MAX_TASKS = 30;
export const TASK_MAX_CHARS = 200;
const WHITESPACE = /\s+/g;

export type Note = { id: string; text: string; createdAt: string };
export type TaskStatus = "pending" | "in_progress" | "done" | "cancelled";
export type Task = { id: string; text: string; status: TaskStatus };
export type ProjectContext = { folder: string; notes: Note[]; tasks: Task[] };

export const TASK_STATUSES = ["pending", "in_progress", "done", "cancelled"] as const;

const FileShape = z.object({
  folder: z.string(),
  notes: z.array(z.object({ id: z.string(), text: z.string(), createdAt: z.string() })),
  tasks: z.array(z.object({ id: z.string(), text: z.string(), status: z.enum(TASK_STATUSES) })),
});

// The same for every clone of a repository, even after it moves: the hash of
// its oldest root commit. Outside git, or before the first commit, the hash
// of the folder's real path.
export function projectId(folder: string): string {
  const roots = spawnSync("git", ["rev-list", "--max-parents=0", "--reverse", "HEAD"], { cwd: folder, encoding: "utf8", windowsHide: true });
  const root = roots.status === 0 ? roots.stdout.split(/\r?\n/)[0]?.trim() : undefined;
  const key = root ? `git:${root}` : `dir:${fs.realpathSync.native(folder)}`;
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
}

// One line, so a note cannot fake a heading in the context block.
function oneLine(text: string): string {
  return text.replace(WHITESPACE, " ").trim();
}

function nextId(prefix: string, ids: string[]): string {
  const used = ids.map((id) => Number(id.slice(prefix.length))).filter(Number.isFinite);
  return `${prefix}${Math.max(0, ...used) + 1}`;
}

export class ContextStore {
  readonly #file: string;
  #context: ProjectContext;

  private constructor(file: string, context: ProjectContext) {
    this.#file = file;
    this.#context = context;
  }

  static load(baseDir: string, folder: string): ContextStore {
    const file = path.join(baseDir, projectId(folder), "context.json");
    if (!fs.existsSync(file)) return new ContextStore(file, { folder, notes: [], tasks: [] });
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      throw new Error(`The memory file ${file} is not valid JSON (${(err as Error).message}). Fix it, or delete it to start with no notes.`);
    }
    const shape = FileShape.safeParse(parsed);
    if (!shape.success) throw new Error(`The memory file ${file} has an unexpected shape (${shape.error.issues[0]?.message}). Fix it, or delete it to start with no notes.`);
    // The folder may have moved since; the file says where the project is now.
    return new ContextStore(file, { ...shape.data, folder });
  }

  get(): ProjectContext {
    return structuredClone(this.#context);
  }

  remember(raw: string): { kind: "added"; note: Note } | { kind: "duplicate"; note: Note } | { kind: "full" } | { kind: "too_long" } {
    const text = oneLine(raw);
    if (text.length > NOTE_MAX_CHARS) return { kind: "too_long" };
    const same = this.#context.notes.find((n) => n.text === text);
    if (same) return { kind: "duplicate", note: same };
    if (this.#context.notes.length >= MAX_NOTES) return { kind: "full" };
    const note: Note = { id: nextId("n", this.#context.notes.map((n) => n.id)), text, createdAt: new Date().toISOString() };
    this.#save({ ...this.#context, notes: [...this.#context.notes, note] });
    return { kind: "added", note };
  }

  forget(id: string): Note | undefined {
    const note = this.#context.notes.find((n) => n.id === id);
    if (!note) return undefined;
    this.#save({ ...this.#context, notes: this.#context.notes.filter((n) => n.id !== id) });
    return note;
  }

  // Replaces the whole list, as Claude Code's TodoWrite does. A task keeps its
  // id when Gemini passes it back.
  setTasks(input: Array<{ id?: string; text: string; status: TaskStatus }>): { kind: "ok"; tasks: Task[] } | { kind: "error"; message: string } {
    if (input.length > MAX_TASKS) return { kind: "error", message: `At most ${MAX_TASKS} tasks; drop done and cancelled ones first.` };
    if (input.filter((t) => t.status === "in_progress").length > 1) return { kind: "error", message: "At most one task may be in_progress at a time." };
    const tooLong = input.find((t) => oneLine(t.text).length > TASK_MAX_CHARS);
    if (tooLong) return { kind: "error", message: `A task may have at most ${TASK_MAX_CHARS} characters; shorten "${oneLine(tooLong.text).slice(0, 40)}…".` };
    const known = new Set(this.#context.tasks.map((t) => t.id));
    const ids: string[] = [...known];
    const tasks: Task[] = input.map((t) => {
      const id = t.id && known.has(t.id) ? t.id : nextId("t", ids);
      ids.push(id);
      return { id, text: oneLine(t.text), status: t.status };
    });
    this.#save({ ...this.#context, tasks });
    return { kind: "ok", tasks };
  }

  #save(next: ProjectContext): void {
    writePrivateFile(this.#file, JSON.stringify(next, null, 2));
    this.#context = next;
  }
}
