// An MCP client that connects the way Gemini does: OAuth first, then
// Streamable HTTP with the access token.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { connectWithOAuth } from "./oauthClient.ts";
import type { TestApp } from "./testApp.ts";

export type ToolResult = { isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> };

export async function connectMcp(app: TestApp): Promise<{ client: Client; token: string }> {
  const { accessToken } = await connectWithOAuth(app.base, app.readCode);
  const client = new Client({ name: "gemini-like", version: "0.1.0" }, { capabilities: { roots: { listChanged: true } } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", app.base), {
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    }),
  );
  return { client, token: accessToken };
}

export function textOf(result: unknown): string {
  return (result as ToolResult).content.map((c) => c.text ?? "").join("\n");
}
