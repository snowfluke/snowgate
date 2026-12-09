import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type express from "express";
import { createApp } from "../../src/app.ts";
import { GeminiOAuthProvider } from "../../src/oauth/provider.ts";
import { StateFile } from "../../src/oauth/stateFile.ts";
import type { ApprovalNotice } from "../../src/oauth/approvals.ts";

export type TestApp = {
  base: URL;
  provider: GeminiOAuthProvider;
  notices: ApprovalNotice[];
  logs: string[];
  statePath: string;
  advance(ms: number): void;
  readCode(): Promise<string>;
  close(): Promise<void>;
};

const okHandler: express.RequestHandler = (req, res) => {
  res.json({ ok: true, clientId: req.auth?.clientId });
};

// Starts the real app on 127.0.0.1 with a fake clock. The port is taken first,
// because the provider needs the public URL before the app exists.
export async function startTestApp(
  opts: { statePath?: string; mcpHandler?: express.RequestHandler; port?: number } = {},
): Promise<TestApp> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  const base = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);

  let clock = Date.now();
  const notices: ApprovalNotice[] = [];
  const logs: string[] = [];
  const statePath = opts.statePath ?? path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sgg-app-")), "state.json");
  const provider = new GeminiOAuthProvider({
    state: StateFile.load(statePath, base.origin),
    resourceUrl: new URL("/mcp", base),
    now: () => clock,
    onNotice: (n) => notices.push(n),
  });
  const app = createApp({ publicUrl: base, provider, mcpHandler: opts.mcpHandler ?? okHandler, log: (l) => logs.push(l) });
  // Tests restart servers on the same port; without this, fetch reuses a
  // keep-alive socket to the closed server and fails with ECONNRESET.
  server.on("request", (req, res) => {
    res.setHeader("connection", "close");
    app(req, res);
  });

  return {
    base,
    provider,
    notices,
    logs,
    statePath,
    advance: (ms) => {
      clock += ms;
    },
    readCode: async () => {
      const last = notices.findLast((n) => n.kind === "code");
      if (!last || last.kind !== "code") throw new Error("no approval code yet");
      return last.code;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
