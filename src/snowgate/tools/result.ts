// The shape of every tool result, and the wrapper that logs each call and turns
// errors into tool errors Gemini can read.
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "../deps.ts";
import { logCall } from "../output.ts";
import { OutsideFolderError } from "../paths.ts";
import { budgetNote } from "../readBudget.ts";

// MCP treats a missing destructiveHint as true, and Gemini then labels a
// read-only tool "Destructive" (Task 3 probe), so read-only tools say false.
export const READ_ONLY = { readOnlyHint: true, destructiveHint: false } as const;
export const DESTRUCTIVE = { destructiveHint: true } as const;

// Counts a result toward the reading budget, and adds the budget note once
// the turn has read a lot. server.ts runs every tool result through this.
export function account(deps: SnowgateDeps, result: CallToolResult): CallToolResult {
  const chars = result.content.reduce((n, c) => n + (c.type === "text" ? c.text.length : 0), 0);
  deps.budget.record(chars);
  if (!deps.budget.overSoft()) return result;
  return { ...result, content: [...result.content, { type: "text", text: budgetNote(deps.budget.used()) }] };
}

export function text(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

export function failure(value: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: value }] };
}

// Runs a tool body; an outside-folder path or a file error becomes a tool error
// that Gemini can read, never an exception that drops the request.
export async function guarded(deps: SnowgateDeps, tool: string, arg: string, body: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    const result = await body();
    logCall(deps, tool, arg, result.isError ? "error" : "ok");
    return result;
  } catch (err) {
    logCall(deps, tool, arg, err instanceof OutsideFolderError ? "refused (outside folder)" : "error");
    const code = (err as NodeJS.ErrnoException).code;
    if (err instanceof OutsideFolderError) return failure(err.message);
    if (code === "ENOENT") return failure(`${arg} does not exist.`);
    if (code === "EISDIR") return failure(`${arg} is a folder; use list_directory.`);
    return failure(`${tool} failed: ${(err as Error).message}`);
  }
}
