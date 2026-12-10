// A stand-in for the gortex command, for tests: it answers the commands
// Snowgate runs and echoes the arguments each MCP tool call receives.
import fs from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const args = process.argv.slice(2);
const record = (line: string) => fs.appendFileSync(process.env.FAKE_GORTEX_LOG!, `${line}\n`);

if (args[0] === "daemon" && args[1] === "status") process.exit(process.env.FAKE_GORTEX_DAEMON === "running" ? 0 : 1);
if (args[0] === "daemon" && args[1] === "stop") {
  record("daemon stop");
  process.exit(0);
}
if (args[0] === "daemon" && args[1] === "start") {
  record("daemon start");
  process.exit(0);
}
if (args[0] === "track") {
  record(`track ${args[1]}`);
  // The first track after a daemon start is refused, as real Gortex does.
  const tries = fs.readFileSync(process.env.FAKE_GORTEX_LOG!, "utf8").match(/^track /gm)?.length ?? 0;
  if (process.env.FAKE_GORTEX_DAEMON !== "running" && tries === 1) {
    process.stderr.write('{"level":"info"}\nError: the gortex daemon is still resolving graph admission; retry shortly\n');
    process.exit(1);
  }
  if (process.env.FAKE_GORTEX_TRACK === "fail") {
    process.stderr.write("Error: the folder is not a repository\n");
    process.exit(3);
  }
  process.exit(0);
}

const readOnly = { readOnlyHint: true, destructiveHint: false };
const server = new Server({ name: "fake-gortex", version: "1" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    { name: "search_symbols", inputSchema: { type: "object", properties: { query: {}, compact: {}, max_bytes: {}, repo: {} } }, annotations: readOnly },
    { name: "get_symbol_source", inputSchema: { type: "object", properties: { id: {}, allow_secrets: {}, workspace: {} } }, annotations: readOnly },
    { name: "get_callers", inputSchema: { type: "object", properties: { id: {} } }, annotations: { readOnlyHint: false } },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, (req) => {
  if (req.params.arguments?.id === "missing") return { isError: true, content: [{ type: "text", text: "symbol not found: missing" }] };
  return { content: [{ type: "text", text: `${req.params.name} ${JSON.stringify(req.params.arguments)}` }] };
});
await server.connect(new StdioServerTransport());
