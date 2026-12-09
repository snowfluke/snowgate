// Forwards Gemini's /mcp requests, already authenticated by the OAuth layer,
// to supergateway on 127.0.0.1. It swaps Gemini's access token for the
// internal key, streams responses without buffering them, and changes one
// thing in one message: it removes "roots" from initialize.
import http from "node:http";
import type { RequestHandler } from "express";

// Large enough for any file Gemini writes in one call.
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const FORWARDED_REQUEST_HEADERS = ["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
const RETURNED_RESPONSE_HEADERS = ["content-type", "mcp-session-id", "cache-control"];

type Message = { method?: unknown; params?: { capabilities?: Record<string, unknown> } };

// Gemini declares the roots capability, but its roots name nothing on this
// disk. If the filesystem server saw it, it would send roots/list and make
// every tool call wait for an answer that only a GET stream could carry.
// Without it, the folder from the command line is the only boundary.
export function stripRoots(message: unknown): unknown {
  if (Array.isArray(message)) return message.map(stripRoots);
  if (typeof message !== "object" || message === null) return message;
  const m = message as Message;
  if (m.method === "initialize" && m.params?.capabilities && "roots" in m.params.capabilities) {
    const { roots: _roots, ...capabilities } = m.params.capabilities;
    return { ...m, params: { ...m.params, capabilities } };
  }
  return message;
}

function isInitialize(message: unknown): boolean {
  if (Array.isArray(message)) return message.some(isInitialize);
  return typeof message === "object" && message !== null && (message as Message).method === "initialize";
}

async function readBody(req: http.IncomingMessage): Promise<Buffer | "too_large"> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return "too_large";
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function rewrite(body: Buffer): Buffer {
  if (body.length === 0) return body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    // Not JSON: forward as is and let supergateway answer with its own error.
    return body;
  }
  return isInitialize(parsed) ? Buffer.from(JSON.stringify(stripRoots(parsed))) : body;
}

export function createMcpProxy(opts: { upstream: URL; apiKey: string }): RequestHandler {
  return async (req, res) => {
    let body: Buffer = Buffer.alloc(0);
    if (req.method === "POST") {
      const read = await readBody(req);
      if (read === "too_large") {
        res.status(413).json({ error: "request_too_large", max_bytes: MAX_BODY_BYTES });
        return;
      }
      body = rewrite(read);
    }

    const headers: http.OutgoingHttpHeaders = { authorization: `Bearer ${opts.apiKey}` };
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = req.headers[name];
      if (value !== undefined) headers[name] = value;
    }
    if (req.method === "POST") headers["content-length"] = body.length;

    const upstream = http.request(opts.upstream, { method: req.method, headers }, (up) => {
      res.status(up.statusCode ?? 502);
      for (const name of RETURNED_RESPONSE_HEADERS) {
        const value = up.headers[name];
        if (value !== undefined) res.setHeader(name, value);
      }
      res.flushHeaders();
      up.pipe(res);
    });

    upstream.on("error", () => {
      if (!res.headersSent) res.status(502).json({ error: "gateway_unavailable" });
      else res.destroy();
    });
    // Gemini went away mid-response: stop the upstream request too.
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.end(body);
  };
}
