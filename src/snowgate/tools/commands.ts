// run_command and run_readonly_command, and decide(): the one place where the
// guard, the confirmation codes and the environment meet. start_process uses
// decide() too, so every command Gemini starts passes the same checks.
import os from "node:os";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "../deps.ts";
import { commandEnv, withSafeGit } from "../env.ts";
import { classify } from "../guard/classify.ts";
import { logCall } from "../output.ts";
import { DEFAULT_COMMAND_SECONDS, MAX_COMMAND_SECONDS, runShell, type RunResult } from "../shell.ts";
import { DESTRUCTIVE, failure, READ_ONLY, text } from "./result.ts";

export type CommandTool = "run_command" | "start_process";

export type Decision = { kind: "refuse"; text: string; status: string } | { kind: "run"; env: NodeJS.ProcessEnv; status: string };

const LOCKED = "BLOCKED: confirmations are locked after 10 wrong codes; the user must restart Snowgate.";

function blocked(reasons: string[]): string {
  return `BLOCKED: this command ${reasons.join("; it also ")}, so it did not run. Tell the user why, and do not look for a way around it.`;
}

export async function decide(command: string, code: string | undefined, deps: SnowgateDeps, tool: CommandTool): Promise<Decision> {
  if (deps.shell.kind === "missing") {
    return { kind: "refuse", text: `BLOCKED: Git Bash is not installed on this computer, so commands cannot run. Tell the user: ${deps.shell.fix}`, status: "no shell" };
  }
  const verdict = await classify(command, { folder: deps.folder, home: os.homedir() });
  if (verdict.kind === "blocked") return { kind: "refuse", text: blocked(verdict.reasons), status: "BLOCKED" };
  if (verdict.kind !== "confirm") return { kind: "run", env: commandEnv(process.env, { confirmed: false }), status: verdict.kind };

  const reason = verdict.reasons.join("; it also ");
  const result = deps.confirmations.check(command, reason, code);
  switch (result.kind) {
    case "run":
      return { kind: "run", env: commandEnv(process.env, { confirmed: true }), status: "confirmed by code" };
    case "pending":
      return {
        kind: "refuse",
        status: "needs confirmation",
        text: [
          `NEEDS CONFIRMATION: this command ${result.reason}, so it did not run.`,
          "Ask the user for the 6-digit code shown in the Snowgate terminal. Do not guess it.",
          `Then call ${tool} again with the same command and confirm_code.`,
        ].join("\n"),
      };
    case "wrong_code":
      return {
        kind: "refuse",
        status: "wrong code",
        text: `NEEDS CONFIRMATION: that code is wrong (${result.attemptsLeft} attempts left), so the command did not run. Ask the user to read the code in the Snowgate terminal again. Do not guess it.`,
      };
    case "failed":
      return {
        kind: "refuse",
        status: "code cancelled",
        text: `BLOCKED: 3 wrong codes for this command, so its code is cancelled and the command did not run. Tell the user. If they still want it, call ${tool} again without confirm_code to get a new code in the terminal.`,
      };
    case "locked":
      return { kind: "refuse", text: LOCKED, status: "locked" };
  }
}

// run_readonly_command never asks for a code: a command that is not
// read-only goes back to Gemini, to send through run_command and its card.
async function decideReadonly(command: string, deps: SnowgateDeps): Promise<Decision> {
  if (deps.shell.kind === "missing") return decide(command, undefined, deps, "run_command");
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

async function runCommand(
  deps: SnowgateDeps,
  tool: "run_command" | "run_readonly_command",
  input: { command: string; timeout_seconds?: number; confirm_code?: string },
): Promise<CallToolResult> {
  const decision = tool === "run_readonly_command" ? await decideReadonly(input.command, deps) : await decide(input.command, input.confirm_code, deps, "run_command");
  if (decision.kind === "refuse") {
    logCall(deps, tool, input.command, decision.status);
    return failure(decision.text);
  }
  const timeoutSeconds = input.timeout_seconds ?? DEFAULT_COMMAND_SECONDS;
  // decide() refused already when the shell is missing.
  const bash = deps.shell.kind === "bash" ? deps.shell.path : "";
  const result = await runShell({ bash, command: input.command, cwd: deps.folder, env: decision.env, timeoutMs: timeoutSeconds * 1000 });
  const outcome = result.timedOut ? `timed out after ${timeoutSeconds} s` : `exit ${result.exitCode ?? "killed"} · ${seconds(result.durationMs)}`;
  logCall(deps, tool, input.command, `${decision.status} · ${outcome}`);
  return text(formatRun(result, timeoutSeconds));
}

export function registerCommandTools(server: McpServer, deps: SnowgateDeps): void {
  server.registerTool(
    "run_command",
    {
      description: [
        "Run a shell command with bash in the shared folder, as the user: builds, tests, installs, git, and mv, cp, rm and mkdir.",
        `Every call starts in the shared folder; cd does not carry over to the next call. It stops after timeout_seconds (default ${DEFAULT_COMMAND_SECONDS}, at most ${MAX_COMMAND_SECONDS}); use start_process for servers, watchers and long jobs.`,
        "A result that starts with BLOCKED: means the command did not run: tell the user why, and do not look for a way around it.",
        "A result that starts with NEEDS CONFIRMATION: means the user must read you a 6-digit code from the Snowgate terminal; never guess it.",
      ].join(" "),
      inputSchema: {
        command: z.string().min(1),
        timeout_seconds: z.number().int().min(1).max(MAX_COMMAND_SECONDS).optional(),
        confirm_code: z.string().optional().describe("The 6-digit code the user read from the Snowgate terminal"),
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
