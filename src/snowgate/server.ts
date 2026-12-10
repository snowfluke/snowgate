// The /mcp endpoint: Snowgate's own MCP server, inside this process.
// Stateless: every POST gets a fresh server and transport, built with the
// current instructions. Shared state lives in SnowgateDeps, not in sessions.
import fs from "node:fs";
import type { RequestHandler } from "express";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { SnowgateDeps } from "./deps.ts";
import { registerCommandTools } from "./tools/commands.ts";
import { registerFileTools } from "./tools/files.ts";
import { registerProcessTools } from "./tools/processes.ts";
import { registerSearchTools } from "./tools/search.ts";
import { VERSION } from "./version.ts";

// ponytail: stateless only. If Gemini needs sessions (plan Task 3), add a
// "stateful" mode here, with transports kept by mcp-session-id and a 5-minute idle close.
export type McpMode = "stateless";

const MAX_BODY = "20mb";

function buildServer(deps: SnowgateDeps, instructions: string): McpServer {
  const server = new McpServer(
    { name: "snowgate", title: "Snowgate", version: VERSION },
    instructions ? { instructions } : {},
  );
  registerFileTools(server, deps);
  registerSearchTools(server, deps);
  registerCommandTools(server, deps);
  registerProcessTools(server, deps);
  return server;
}

export function createMcpHandler(opts: { mode: McpMode; deps: SnowgateDeps; instructions: () => string }): RequestHandler {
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
      const server = buildServer(deps, opts.instructions());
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
