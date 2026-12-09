// The one HTTP server that the ngrok tunnel points at: OAuth endpoints, the
// approval form, and /mcp, which only opens with a valid access token.
import express from "express";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { SCOPE, type GeminiOAuthProvider } from "./oauth/provider.ts";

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
    res.on("finish", () => opts.log(`${line} ${res.statusCode} ${Date.now() - started}ms`));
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

  return app;
}
