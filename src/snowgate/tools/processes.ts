// start_process, read_process_output, stop_process and list_processes: for
// servers, watchers and jobs that take longer than Gemini waits for a call.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "../deps.ts";
import { logCall } from "../output.ts";
import type { ProcessInfo } from "../processes.ts";
import { decide } from "./commands.ts";
import { DESTRUCTIVE, failure, READ_ONLY, text } from "./result.ts";

// Long enough for a dev server to print its URL, short enough for Gemini's deadline.
const FIRST_OUTPUT_MS = 1500;

function statusLine(info: ProcessInfo): string {
  const status = info.status === "exited" ? `exited with code ${info.exitCode ?? "(none)"}` : info.status;
  return `${info.id} (${info.name}): ${status}`;
}

function unknown(id: string): CallToolResult {
  return failure(`There is no process ${id}. list_processes shows the ids.`);
}

// Starts a process that decide() let through, or that the person approved.
export async function launchProcess(
  deps: SnowgateDeps,
  tool: string,
  input: { command: string; name: string | undefined; env: NodeJS.ProcessEnv; status: string },
): Promise<CallToolResult> {
  const started = deps.processes.start(input.command, input.name, input.env);
  if (started.kind === "limit") {
    logCall(deps, tool, input.command, "refused (5 running)");
    return failure("5 processes are running already. Stop one with stop_process first; list_processes shows them.");
  }
  const { id } = started.info;
  logCall(deps, tool, input.command, `${input.status} · started ${id}`);
  await new Promise((resolve) => setTimeout(resolve, FIRST_OUTPUT_MS));
  const first = deps.processes.read(id, undefined)!;
  return text(
    [
      statusLine(first.info),
      `Read more output with read_process_output id=${id} since=${first.next}; stop it with stop_process id=${id}.`,
      first.output === "" ? "(no output yet)" : first.output,
    ].join("\n"),
  );
}

async function startProcess(deps: SnowgateDeps, input: { command: string; name?: string }): Promise<CallToolResult> {
  const decision = await decide(input.command, deps, { tool: "start_process", name: input.name });
  if (decision.kind === "refuse") {
    logCall(deps, "start_process", input.command, decision.status);
    return failure(decision.text);
  }
  return launchProcess(deps, "start_process", { command: input.command, name: input.name, env: decision.env, status: decision.status });
}

export function registerProcessTools(server: McpServer, deps: SnowgateDeps): void {
  server.registerTool(
    "start_process",
    {
      description:
        "Start a command that keeps running, such as a dev server, a watcher or a long build, and return at once with its id and first output. It passes the same checks as run_command, including BLOCKED: and NEEDS APPROVAL:. Processes keep running across chats until stop_process or until Snowgate stops. At most 5 run at a time.",
      inputSchema: {
        command: z.string().min(1),
        name: z.string().max(60).optional().describe("A short name to tell processes apart"),
      },
      annotations: { ...DESTRUCTIVE, openWorldHint: true },
    },
    (input) => startProcess(deps, input),
  );
  server.registerTool(
    "read_process_output",
    {
      description: "Read the output of a process from start_process, with its status. Pass since (the number the last read returned) to get only newer output.",
      inputSchema: { id: z.string(), since: z.number().int().min(0).optional() },
      annotations: READ_ONLY,
    },
    async (input) => {
      const r = deps.processes.read(input.id, input.since);
      logCall(deps, "read_process_output", input.id, r ? r.info.status : "unknown id");
      if (!r) return unknown(input.id);
      const lines = [statusLine(r.info), `next since=${r.next}`];
      if (r.skipped > 0) lines.push(`[${r.skipped} older characters not shown]`);
      lines.push(r.output === "" ? "(no new output)" : r.output);
      return text(lines.join("\n"));
    },
  );
  server.registerTool(
    "stop_process",
    {
      description: "Stop a process from start_process, with every process it started.",
      inputSchema: { id: z.string() },
      annotations: DESTRUCTIVE,
    },
    async (input) => {
      const info = await deps.processes.stop(input.id);
      logCall(deps, "stop_process", input.id, info ? info.status : "unknown id");
      return info ? text(statusLine(info)) : unknown(input.id);
    },
  );
  server.registerTool(
    "list_processes",
    {
      description: "List the processes started with start_process in this Snowgate session: id, status, start time, name and command.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      const all = deps.processes.list();
      logCall(deps, "list_processes", "", `${all.length}`);
      if (all.length === 0) return text("No processes. Start one with start_process.");
      return text(all.map((p) => `${statusLine(p)} · started ${p.startedAt} · ${p.command}`).join("\n"));
    },
  );
}
