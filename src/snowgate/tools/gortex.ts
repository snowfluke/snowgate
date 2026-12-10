// The gortex_ tools Gemini sees. Each one lists its own arguments, so only
// these reach Gortex; see ../gortex.ts for why.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SnowgateDeps } from "../deps.ts";
import type { GortexToolName } from "../gortex.ts";
import { cutMiddle } from "../output.ts";
import { failure, guarded, READ_ONLY } from "./result.ts";

const RESULT_MAX_CHARS = 20_000;

const id = z.string().min(1).describe("A symbol id: the file and the name joined by ::, for example src/sum.ts::sum");
const limit = z.number().int().min(1).max(200).optional().describe("The most results to return");
const depth = z.number().int().min(1).max(6).optional().describe("How many levels to follow");

const TOOLS: Record<GortexToolName, { description: string; input: z.ZodRawShape }> = {
  search_symbols: {
    description: "Find functions, classes, types and other symbols by name or by a short description. Each result line gives the kind, the name, and file:line; the other gortex_ tools take file::name as the symbol id.",
    input: { query: z.string().min(1).describe("A name or a short description"), limit },
  },
  find_usages: { description: "List every place that uses a symbol.", input: { id, limit } },
  get_callers: { description: "List the functions that call a function, and their callers, without reading files.", input: { id, depth, limit } },
  get_call_chain: { description: "List what a function calls, and what those functions call.", input: { id, depth, limit } },
  get_dependencies: { description: "List what a symbol or file depends on: imports, calls and types.", input: { id, depth, limit } },
  get_dependents: { description: "List everything that depends on a symbol: what can break when it changes.", input: { id, depth, limit } },
  get_symbol_source: { description: "Return the source of one symbol, with a few lines around it. Smaller than read_file for one function.", input: { id } },
  find_implementations: { description: "List the types that implement an interface.", input: { id } },
};

function answer(result: CallToolResult): CallToolResult {
  const body = result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n").trim();
  const shown = cutMiddle(body === "" ? "No results." : body, RESULT_MAX_CHARS, "ask a narrower question");
  return result.isError ? failure(shown) : { content: [{ type: "text", text: shown }] };
}

// Registered only while Gortex is ready; Gemini reads the tool list again every turn.
export function registerGortexTools(server: McpServer, deps: SnowgateDeps): void {
  const state = deps.gortex.state;
  if (state.kind !== "ready") return;
  for (const [name, tool] of Object.entries(TOOLS) as Array<[GortexToolName, (typeof TOOLS)[GortexToolName]]>) {
    if (!state.options.has(name)) continue;
    server.registerTool(
      `gortex_${name}`,
      { description: `${tool.description} Answered by Gortex's code graph of the folder.`, inputSchema: tool.input, annotations: READ_ONLY },
      (input: Record<string, unknown>) =>
        guarded(deps, `gortex_${name}`, String(input.id ?? input.query ?? ""), async () => answer(await deps.gortex.call(name, input))),
    );
  }
}
