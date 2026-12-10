// The /mcp endpoint: Snowgate's own MCP server, inside this process.
// Stateless: every POST gets a fresh server and transport, built with the
// current context block. Shared state lives in SnowgateDeps, not in sessions;
// the Task 3 probe showed Gemini works this way (it opens a session per turn).
import fs from "node:fs";
import type { RequestHandler } from "express";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildContextBlock, findProjectFile } from "./context/block.ts";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "./deps.ts";
import { registerApprovalTool } from "./tools/approve.ts";
import { registerCommandTools } from "./tools/commands.ts";
import { registerContextTools } from "./tools/context.ts";
import { registerFileTools } from "./tools/files.ts";
import { registerGortexTools } from "./tools/gortex.ts";
import { registerProcessTools } from "./tools/processes.ts";
import { registerProjectMapTool } from "./tools/projectMap.ts";
import { account } from "./tools/result.ts";
import { registerSearchTools } from "./tools/search.ts";
import { VERSION } from "./version.ts";

const MAX_BODY = "20mb";

type ToolCallback = (...args: never[]) => Promise<CallToolResult>;

// Every tool's result counts toward the reading budget, in this one place,
// so a new tool cannot forget it.
function countResults(server: McpServer, deps: SnowgateDeps): void {
  const register = server.registerTool.bind(server) as (name: string, config: unknown, cb: ToolCallback) => unknown;
  const counted = (name: string, config: unknown, cb: ToolCallback) => register(name, config, (async (...args: never[]) => account(deps, await cb(...args))) as ToolCallback);
  (server as unknown as { registerTool: typeof counted }).registerTool = counted;
}

function buildServer(deps: SnowgateDeps): McpServer {
  const contextBlock = buildContextBlock({ folder: deps.folder, projectFile: findProjectFile(deps.folder), context: deps.context.get() });
  const server = new McpServer({ name: "snowgate", title: "Snowgate", version: VERSION }, { instructions: contextBlock });
  countResults(server, deps);
  registerFileTools(server, deps);
  registerProjectMapTool(server, deps);
  registerSearchTools(server, deps);
  registerGortexTools(server, deps);
  registerCommandTools(server, deps);
  registerProcessTools(server, deps);
  registerContextTools(server, deps, contextBlock);
  registerApprovalTool(server, deps);
  return server;
}

export function createMcpHandler(opts: { deps: SnowgateDeps }): RequestHandler {
  const json = express.json({ limit: MAX_BODY });
  // Every tool compares against real paths, so the folder is one too. The
  // native form expands Windows short names such as RUNNER~1.
  const deps: SnowgateDeps = { ...opts.deps, folder: fs.realpathSync.native(opts.deps.folder) };
  return (req, res, next) => {
    // Without sessions there is no stream to open (GET) or session to end (DELETE).
    if (req.method !== "POST") {
      res.status(405).set("Allow", "POST").json({ error: "method_not_allowed" });
      return;
    }
    json(req, res, (err?: unknown) => {
      if (err) return next(err);
      const server = buildServer(deps);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      server
        .connect(transport)
        .then(() => transport.handleRequest(req, res, req.body))
        .catch(next);
    });
  };
}
