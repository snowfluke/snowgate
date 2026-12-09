// The one HTTP server that the ngrok tunnel points at: OAuth endpoints, the
// approval form, and /mcp, which only opens with a valid access token.
import express from "express";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { SCOPE, type GeminiOAuthProvider } from "./oauth/provider.ts";

const AUTH_ERROR_DESCRIPTION = /error_description="([^"]*)"/;

export function createApp(opts: {
  publicUrl: URL;
  provider: GeminiOAuthProvider;
  mcpHandler: express.RequestHandler;
  log: (line: string) => void;
}): express.Express {
  const { provider } = opts;
  const app = express();
  // ngrok is the one proxy in front, so its X-Forwarded-For is the client's address.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    const started = Date.now();
    // req.path, never req.url: query strings carry codes and state.
    const line = `${req.method} ${req.path}`;
    res.on("finish", () => {
      // A refused token says why in WWW-Authenticate (never the token itself),
      // so the log can explain a 401 that Gemini recovers from or not.
      const reason = res.statusCode === 401 ? AUTH_ERROR_DESCRIPTION.exec(String(res.getHeader("www-authenticate") ?? ""))?.[1] : undefined;
      opts.log(`${line} ${res.statusCode} ${Date.now() - started}ms${reason ? ` (${reason})` : ""}`);
    });
    next();
  });

  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: opts.publicUrl,
      resourceServerUrl: provider.resourceUrl,
      scopesSupported: [SCOPE],
      // The SDK's default makes client secrets expire after 30 days, which
      // would break Gemini's refreshes; access is limited by the tokens instead.
      clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
    }),
  );

  app.post("/approve", express.urlencoded({ extended: false }), provider.handleApprove);

  // No body parser here: the /mcp handler reads the raw body itself.
  app.all(
    "/mcp",
    requireBearerAuth({
      verifier: provider,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(provider.resourceUrl),
      expectedResource: provider.resourceUrl,
    }),
    opts.mcpHandler,
  );

  // Last: answers errors without Express's default page, which shows a stack
  // trace with this computer's paths to anyone who can reach the URL.
  const onError: express.ErrorRequestHandler = (err: { status?: number; statusCode?: number; message?: string }, req, res, _next) => {
    const status = err.status ?? err.statusCode ?? 500;
    opts.log(`${req.method} ${req.path} error ${status}: ${err.message ?? "unknown error"}`);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.status(status).json({ error: status >= 500 ? "server_error" : "invalid_request" });
  };
  app.use(onError);

  return app;
}
