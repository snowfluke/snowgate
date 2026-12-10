// run_command and run_readonly_command, and decide(): the one place where the
// guard, the command approvals and the environment meet. start_process uses
// decide() too, so every command Gemini starts passes the same checks.
import os from "node:os";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PendingCommand } from "../commandApprovals.ts";
import type { SnowgateDeps } from "../deps.ts";
import { commandEnv, withSafeGit } from "../env.ts";
import { classify } from "../guard/classify.ts";
import { logCall } from "../output.ts";
import { DEFAULT_COMMAND_SECONDS, MAX_COMMAND_SECONDS, runShell, type RunResult } from "../shell.ts";
import { DESTRUCTIVE, failure, READ_ONLY, text } from "./result.ts";

export type Decision = { kind: "refuse"; text: string; status: string } | { kind: "run"; env: NodeJS.ProcessEnv; status: string };

function blocked(reasons: string[]): string {
  return `BLOCKED: this command ${reasons.join("; it also ")}, so it did not run. Tell the user why, and do not look for a way around it.`;
}

// pending says how to run the command once the person approves it.
export async function decide(command: string, deps: SnowgateDeps, pending: PendingCommand): Promise<Decision> {
  if (deps.shell.kind === "missing") {
    return { kind: "refuse", text: `BLOCKED: Git Bash is not installed on this computer, so commands cannot run. Tell the user: ${deps.shell.fix}`, status: "no shell" };
  }
  const verdict = await classify(command, { folder: deps.folder, home: os.homedir() });
  if (verdict.kind === "blocked") return { kind: "refuse", text: blocked(verdict.reasons), status: "BLOCKED" };
  if (verdict.kind !== "confirm") return { kind: "run", env: commandEnv(process.env, { confirmed: false }), status: verdict.kind };

  const reason = verdict.reasons.join("; it also ");
  deps.approvals.request(command, reason, pending);
  return {
    kind: "refuse",
    status: "needs approval",
    text: [
      `NEEDS APPROVAL: this command ${reason}, so it has not run yet.`,
      `Tell the user in one sentence what it will do, then call ${deps.approvals.toolName()} with the same command.`,
      "Gemini then asks the user in a card, and the command runs only if they allow it.",
    ].join("\n"),
  };
}

// run_readonly_command never asks for approval: a command that is not
// read-only goes back to Gemini, to send through run_command and its card.
async function decideReadonly(command: string, deps: SnowgateDeps): Promise<Decision> {
  if (deps.shell.kind === "missing") return decide(command, deps, { tool: "run_command", timeoutSeconds: DEFAULT_COMMAND_SECONDS });
  const verdict = await classify(command, { folder: deps.folder, home: os.homedir() });
  if (verdict.kind === "blocked") return { kind: "refuse", text: blocked(verdict.reasons), status: "BLOCKED" };
  if (verdict.kind !== "readonly") {
    return {
      kind: "refuse",
      text: "This command is not read-only, so run_readonly_command refused it. Use run_command, which shows the user a confirmation card.",
      status: "refused (not read-only)",
    };
  }
  return { kind: "run", env: withSafeGit(commandEnv(process.env, { confirmed: false })), status: "readonly" };
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatRun(r: RunResult, timeoutSeconds: number): string {
  const lines: string[] = [];
  if (r.timedOut) {
    lines.push(
      `Timed out after ${timeoutSeconds} s; the command and its child processes were stopped. Use start_process for servers, watchers and long jobs${timeoutSeconds < MAX_COMMAND_SECONDS ? `, or raise timeout_seconds (up to ${MAX_COMMAND_SECONDS})` : ""}.`,
    );
  } else {
    lines.push(`exit ${r.exitCode ?? "(killed)"} · ${seconds(r.durationMs)}`);
  }
  if (r.leftoversStopped) lines.push("A process it left running in the background was stopped. Use start_process to keep a server running.");
  lines.push(r.output === "" ? "(no output)" : r.output);
  return lines.join("\n");
}

// Runs a command that decide() let through, or that the person approved.
export async function executeCommand(
  deps: SnowgateDeps,
  tool: string,
  input: { command: string; timeoutSeconds: number; env: NodeJS.ProcessEnv; status: string },
): Promise<CallToolResult> {
  // decide() refused already when the shell is missing.
  const bash = deps.shell.kind === "bash" ? deps.shell.path : "";
  const result = await runShell({ bash, command: input.command, cwd: deps.folder, env: input.env, timeoutMs: input.timeoutSeconds * 1000 });
  const outcome = result.timedOut ? `timed out after ${input.timeoutSeconds} s` : `exit ${result.exitCode ?? "killed"} · ${seconds(result.durationMs)}`;
  logCall(deps, tool, input.command, `${input.status} · ${outcome}`);
  return text(formatRun(result, input.timeoutSeconds));
}

async function runCommand(deps: SnowgateDeps, tool: "run_command" | "run_readonly_command", input: { command: string; timeout_seconds?: number }): Promise<CallToolResult> {
  const timeoutSeconds = input.timeout_seconds ?? DEFAULT_COMMAND_SECONDS;
  const decision = tool === "run_readonly_command" ? await decideReadonly(input.command, deps) : await decide(input.command, deps, { tool: "run_command", timeoutSeconds });
  if (decision.kind === "refuse") {
    logCall(deps, tool, input.command, decision.status);
    return failure(decision.text);
  }
  return executeCommand(deps, tool, { command: input.command, timeoutSeconds, env: decision.env, status: decision.status });
}

export function registerCommandTools(server: McpServer, deps: SnowgateDeps): void {
  server.registerTool(
    "run_command",
    {
      description: [
        "Run a shell command with bash in the shared folder, as the user: builds, tests, installs, git, and mv, cp, rm and mkdir.",
        `Every call starts in the shared folder; cd does not carry over to the next call. It stops after timeout_seconds (default ${DEFAULT_COMMAND_SECONDS}, at most ${MAX_COMMAND_SECONDS}); use start_process for servers, watchers and long jobs.`,
        "A result that starts with BLOCKED: means the command did not run: tell the user why, and do not look for a way around it.",
        "A result that starts with NEEDS APPROVAL: names a tool to call next, so that the user can allow the command in a card.",
      ].join(" "),
      inputSchema: {
        command: z.string().min(1),
        timeout_seconds: z.number().int().min(1).max(MAX_COMMAND_SECONDS).optional(),
      },
      annotations: { ...DESTRUCTIVE, openWorldHint: true },
    },
    (input) => runCommand(deps, "run_command", input),
  );
  server.registerTool(
    "run_readonly_command",
    {
      description:
        "Run a command that only reads, with no confirmation card: ls, cat, head, tail, wc, grep, rg, find (without -exec or -delete), tree, and git status, log, diff, show and blame. Anything else is refused; use run_command for it.",
      inputSchema: { command: z.string().min(1) },
      annotations: READ_ONLY,
    },
    (input) => runCommand(deps, "run_readonly_command", input),
  );
}
