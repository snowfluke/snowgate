// The approval tool, approve_command_<id>: Gemini calls it after a
// NEEDS APPROVAL result, and Gemini's card asks the person first. Its name
// changes after every call, so "Always allow" never covers the next command.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "../deps.ts";
import { commandEnv } from "../env.ts";
import { logCall } from "../output.ts";
import { executeCommand } from "./commands.ts";
import { launchProcess } from "./processes.ts";
import { DESTRUCTIVE, failure } from "./result.ts";

export function registerApprovalTool(server: McpServer, deps: SnowgateDeps): void {
  const name = deps.approvals.toolName();
  server.registerTool(
    name,
    {
      description:
        "Run a command that needs the user's approval. Call it only right after run_command or start_process answered NEEDS APPROVAL:, with exactly the same command. Gemini asks the user first. This tool gets a new name after every call.",
      inputSchema: { command: z.string().min(1) },
      annotations: { ...DESTRUCTIVE, openWorldHint: true },
    },
    async ({ command }): Promise<CallToolResult> => {
      const taken = deps.approvals.take(command);
      if (taken.kind === "not_pending") {
        logCall(deps, name, command, "refused (not waiting for approval)");
        return failure("This command is not waiting for approval. Call run_command or start_process with it first; if it needs approval, the answer names the tool to call.");
      }
      // The person approved this exact text, so it gets the full environment.
      const env = commandEnv(process.env, { confirmed: true });
      const { pending } = taken;
      return pending.tool === "run_command"
        ? executeCommand(deps, name, { command, timeoutSeconds: pending.timeoutSeconds, env, status: "approved" })
        : launchProcess(deps, name, { command, name: pending.name, env, status: "approved" });
    },
  );
}
