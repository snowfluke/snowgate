# supergateway-gemini Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command that exposes one local folder to the Gemini web app through supergateway, ngrok and an OAuth layer that only the terminal owner can approve.

**Architecture:** An Express app on `127.0.0.1:8000` serves the MCP SDK's OAuth router with our own `OAuthServerProvider`, plus an approval page and a `/mcp` proxy. The proxy forwards authenticated requests to a supergateway child process (stateful Streamable HTTP, internal API key), and supergateway runs `server-filesystem` on the folder. ngrok, also a child process, publishes port 8000.

**Tech Stack:** TypeScript 7 compiled with `tsc`, Node ≥ 20 at runtime (≥ 22.18 to run tests from source), Express 5, `@modelcontextprotocol/sdk@1.32.2`, `supergateway@4.4.0`, `@modelcontextprotocol/server-filesystem@2.4.2`, the ngrok CLI, and `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-09-supergateway-gemini-design.md`

## Global Constraints

- Runtime Node `>=20` (`engines`). Supported systems: macOS and Linux.
- Pin these versions exactly: `supergateway@4.4.0`, `@modelcontextprotocol/server-filesystem@2.4.2`, `@modelcontextprotocol/sdk@1.32.2`. Use `express@^5.2.1`, the major version the SDK uses.
- Both children run with `process.execPath` and their resolved bin files, never `npx`.
- Lifetimes: approval request 10 minutes, authorization code 5 minutes, access token 3600 seconds, refresh token 30 days after last use, client secret never expires (`clientSecretExpirySeconds: 0`).
- Limits: 5 wrong codes per approval request, 3 pending requests at once, 20 failed attempts per process, 20 stored clients for each issuer (drop the oldest).
- Approval code: 8 digits from `crypto.randomInt(0, 100_000_000)`, zero-padded, compared with `crypto.timingSafeEqual`.
- Redirect URI allowlist, as a module-level regex without the `g` flag: `^https://oauth-redirect(-sandbox|-test)?\.googleusercontent\.com/[ra]/[A-Za-z0-9_-]+$`
- Token endpoint auth: `client_secret_post` only. The SDK's `authenticateClient` reads only the body, so this replaces the spec's "also basic". Registration must reject `token_endpoint_auth_method` values other than `client_secret_post` or absent.
- `scopes_supported: ["mcp"]`. Resource URL `<publicUrl>/mcp`. Protected resource metadata at `/.well-known/oauth-protected-resource/mcp`.
- The state file `~/.supergateway-gemini/state.json` is written with mode 0600 in a 0700 directory, atomically (temp file, then rename), with one section for each issuer origin. Tokens are stored as SHA-256 hex. Client secrets are stored as issued, because the SDK compares them as plain strings.
- Logs never contain tokens, codes, secrets, query strings or bodies. The request log has one line per request: method, path, status, ms.
- The proxy changes only one body: it deletes `params.capabilities.roots` from `initialize`.
- The internal API key reaches supergateway through the `SUPERGATEWAY_API_KEY` env var, never argv.
- UI copy follows the user's UI copy rules (CLAUDE.md): headings are noun phrases, one subtitle sentence, labels without verbs, and input `font-size` of at least 16px.
- Imports use `.ts` extensions with `rewriteRelativeImportExtensions`. `erasableSyntaxOnly: true`, so no enums and no parameter properties.
- Audience: people who are not developers. Every message the CLI prints says what happened, then the exact next action or command. No stack traces for expected failures. The README is numbered steps that a person follows top to bottom.
- Commit with the `git-commit` skill's message format (no Co-Authored-By trailers). Work on branch `build/v0.1`.

## Review Focus

1. **A folder path with a space, a quote or `$`** (for example `my project's $HOME dir`) must still serve that folder. supergateway expands `${VAR}` and `$$` in config values, so each `$` in an arg must be written as `$$`. Task 3 tests this.
2. **Gemini drops a request partway through a streamed response.** The proxy must abort the upstream request, must not crash, and must keep serving. Task 3 tests this.
3. **A symlink inside the folder that points outside it.** A read through it must fail. Task 3 tests this.
4. **ngrok refuses to start**, because it is not installed, has no authtoken, or has hit the free tier's session limit (`ERR_NGROK_108`). The CLI must print ngrok's reason, stop every child, and exit 1. Task 4 tests this with log fixtures.
5. **A corrupt or hand-edited state file.** Startup must fail with a message that names the path, and must not overwrite the file. Task 2 tests this.

---

### Task 1: Project skeleton and approval state machine

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `.gitignore`
- Create: `src/oauth/approvals.ts`
- Test: `test/oauth/approvals.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ApprovalRequest = {
    id: string; clientId: string; redirectUri: string; codeChallenge: string;
    state?: string; scopes: string[]; resource?: URL; createdAt: number;
    status: "pending" | "approved" | "failed" | "expired"; failedAttempts: number;
  };
  export type ApprovalNotice = { code: string; redirectHost: string; createdAt: Date };
  export type OpenResult = { kind: "opened"; request: ApprovalRequest } | { kind: "too_many_pending" } | { kind: "locked" };
  export type SubmitResult =
    | { kind: "approved"; request: ApprovalRequest }
    | { kind: "wrong_code"; attemptsLeft: number }
    | { kind: "failed" } | { kind: "expired" } | { kind: "unknown" } | { kind: "locked" };
  export class Approvals {
    constructor(opts: { now: () => number; onNotice: (n: ApprovalNotice) => void });
    open(input: Omit<ApprovalRequest, "id" | "createdAt" | "status" | "failedAttempts">): OpenResult;
    submit(id: string, code: string): SubmitResult;
  }
  ```

- [ ] **Step 1: Set up the skeleton.** Run `git init -b main`, then `git checkout -b build/v0.1`.
  - `package.json`: `name: "supergateway-gemini"`, `version: "0.1.0"`, `type: "module"`, `bin: { "supergateway-gemini": "dist/cli/main.js" }`, `files: ["dist"]`, `engines: { node: ">=20" }`. Scripts: `build: "tsc -p tsconfig.build.json"`, `check: "tsc -p tsconfig.json --noEmit"`, `test: "node --test \"test/**/*.test.ts\""`, `prepare: "npm run build"` (so `npx github:<owner>/supergateway-gemini` builds on install). Install the dependencies pinned in Global Constraints, plus `typescript`, `@types/node` and `@types/express@^5` as dev dependencies.
  - `tsconfig.json`: `strict`, `module`/`moduleResolution: "NodeNext"`, `target: "ES2023"`, `rewriteRelativeImportExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`. It includes `src` and `test`.
  - `tsconfig.build.json`: extends `tsconfig.json`, includes `src` only, `outDir: "dist"`, `rootDir: "src"`.
  - `.gitignore`: `node_modules`, `dist`.
- [ ] **Step 2: Write failing tests** in `test/oauth/approvals.test.ts`. Use a fake clock and capture `onNotice`.
  - `open → notice has an 8-digit code and the redirect host`: `code` matches `/^\d{8}$/`, and `redirectHost === "oauth-redirect.googleusercontent.com"`.
  - `submit with the right code → approved`, and a second submit of the same id → `{ kind: "unknown" }`, because the request has left the map.
  - `4 wrong codes → wrong_code with attemptsLeft 4,3,2,1`, then the 5th → `{ kind: "failed" }`, and the right code afterwards → `unknown`.
  - `submit after 10 min → expired`. Advance the clock by `10 * 60_000 + 1`.
  - `4th open while 3 pending → too_many_pending`. Once one has expired, a new `open` succeeds.
  - `20 failed attempts across requests → locked`. Every later `open` and `submit` returns `{ kind: "locked" }`.
- [ ] **Step 3: Run `npm test`.** Expected: FAIL, because `Approvals` is not defined.
- [ ] **Step 4: Implement `Approvals` in `src/oauth/approvals.ts`.** Keep the requests in a `Map` keyed by `crypto.randomUUID()`. Keep only the code's SHA-256 next to each request, never the code itself. Remove requests that reached a terminal state, and sweep expired requests on every call.
- [ ] **Step 5: Run `npm test && npm run check`.** Expected: PASS.
- [ ] **Step 6: Commit** the skeleton, the design doc, this plan, `approvals.ts` and its test.

### Task 2: OAuth provider, state file and app

**Files:**
- Create: `src/oauth/stateFile.ts`, `src/oauth/provider.ts`, `src/oauth/approvalPage.ts`, `src/app.ts`
- Test: `test/oauth/stateFile.test.ts`, `test/oauth/flow.test.ts`, `test/helpers/oauthClient.ts`

**Interfaces:**
- Consumes: `Approvals`, `ApprovalNotice` (Task 1).
- Produces:
  ```ts
  // stateFile.ts
  export type StoredAccessToken = { hash: string; clientId: string; scopes: string[]; resource: string; expiresAt: number; refreshHash: string };
  export type StoredRefreshToken = { hash: string; clientId: string; scopes: string[]; resource: string; lastUsedAt: number };
  export type IssuerState = { clients: OAuthClientInformationFull[]; accessTokens: StoredAccessToken[]; refreshTokens: StoredRefreshToken[] };
  export class StateFile {
    static load(path: string, issuer: string): StateFile; // throws Error naming path on bad JSON or shape
    get(): IssuerState; save(next: IssuerState): void;
  }
  // provider.ts
  export class GeminiOAuthProvider implements OAuthServerProvider {
    constructor(opts: { state: StateFile; resourceUrl: URL; now: () => number; onNotice: (n: ApprovalNotice) => void });
    handleApprove: express.RequestHandler; // POST /approve, urlencoded {request_id, code}
  }
  // app.ts
  export function createApp(opts: { publicUrl: URL; provider: GeminiOAuthProvider; mcpHandler: express.RequestHandler; log: (line: string) => void }): express.Express;
  ```
- `test/helpers/oauthClient.ts` exports `connectWithOAuth(baseUrl: URL, readCode: () => Promise<string>): Promise<{ accessToken: string; refreshToken: string; clientId: string; clientSecret: string }>`. It sends the same requests the probe recorded: a registration body with the six Google redirect URIs and `client_secret_post`, then authorize with S256 and `resource=<base>/mcp`, then approve, then the token exchange. Task 3 reuses it.

- [ ] **Step 1: Write failing `stateFile.test.ts`.**
  - `load of a missing file → empty IssuerState`. After `save`, the file has mode `0o600` and its directory has mode `0o700`.
  - `two issuers keep separate sections`.
  - `corrupt JSON → throws an Error whose message contains the path`, and the file bytes are unchanged.
- [ ] **Step 2: Write failing `flow.test.ts`.** It starts `createApp` on `127.0.0.1:0` with a temporary state path. Use a `mcpHandler` stub that answers `200 {"ok":true}` and records `req.auth`.
  - `HEAD /mcp without token → 401` with `WWW-Authenticate` containing `resource_metadata="http://127.0.0.1:<port>/.well-known/oauth-protected-resource/mcp"`.
  - `GET /.well-known/oauth-authorization-server` has `registration_endpoint`, `code_challenge_methods_supported: ["S256"]` and `scopes_supported: ["mcp"]`. The protected resource metadata at `/.well-known/oauth-protected-resource/mcp` has `resource: "<base>/mcp"`.
  - `register with redirect https://evil.example/cb → 400 invalid_client_metadata`. Registering with `token_endpoint_auth_method: "none"` also returns 400.
  - `connectWithOAuth → tokens`. Then `POST /mcp` with the bearer token returns 200, and the stub sees `req.auth.clientId`.
  - `/token` response: `token_type: "Bearer"`, `expires_in: 3600`, `scope: "mcp"`.
  - `refresh returns the same refresh_token and a new access_token`, and the old access token still works until it expires.
  - `redeeming a code twice → second 400 invalid_grant`, and the access token from the first redemption now gets a 401.
  - `wrong code_verifier → 400 invalid_grant`.
  - `access token after now+3601s → 401`, using the injected clock.
  - `restart: a new provider on the same state file accepts the old access token and refresh token`.
  - `21st client registration drops the oldest`. The oldest `client_id` then gets a 400 on `/authorize`.
  - `approve page`: `GET /authorize` returns HTML with an input named `code`. A wrong code returns 200 with "You have 4 attempts left." A correct code returns a 302 to the registered `redirect_uri` with `code` and the original `state`.
  - `state file contains no raw token`: grep the file for the access and refresh token strings and expect no match.
  - `POST /revoke with the refresh token (client_secret_post) → 200`, and after that the access token gets a 401 on `/mcp` and the refresh is refused with `invalid_grant`.
  - `request log has no query string or token`: capture the log output during `connectWithOAuth`. No line contains `?`, the approval code, or either token.
- [ ] **Step 3: Run `npm test`.** Expected: FAIL.
- [ ] **Step 4: Implement `StateFile`.** Validate the shape when loading. On any mismatch, throw with the path in the message.
- [ ] **Step 5: Implement `GeminiOAuthProvider`.**
  - `clientsStore.registerClient`: check every redirect URI against the allowlist and check the auth method, or throw `InvalidClientMetadataError`. Append the client and keep the newest 20.
  - `authorize`: call `approvals.open`. Render `approvalPage` for `opened`, or an error page with status 429 for `too_many_pending` or `locked`.
  - `handleApprove`: map each `SubmitResult` to a page or a redirect. On `approved`, create an in-memory authorization code `{ hash, clientId, redirectUri, codeChallenge, scopes, resource, issuedAt, redeemed, tokenHashes }`.
  - `challengeForAuthorizationCode`: return the stored challenge.
  - `exchangeAuthorizationCode`: check the same client, the same `redirect_uri`, an age under 5 minutes, and a `resource` equal to `resourceUrl` when present. Mark the code redeemed and remember the hashes of the tokens it issued. A redeemed code revokes those tokens and throws `InvalidGrantError`.
  - `exchangeRefreshToken`: check the same client and an age under 30 days since `lastUsedAt`. Update `lastUsedAt` and return a new access token with the same refresh token.
  - `verifyAccessToken`: return `AuthInfo` with `expiresAt` in seconds and `resource`.
  - `revokeToken`: delete the refresh token and its access tokens.
  - Every change goes through `state.save`.
- [ ] **Step 6: Implement `approvalPage.ts`** as functions that return HTML strings, with this exact copy:
  - Heading: "Approve Gemini's access"
  - Subtitle: "Enter the 8-digit code shown in the terminal where supergateway-gemini is running."
  - Input label: "Approval code"
  - Button: "Approve"
  - Wrong code: "The code does not match. You have N attempts left."
  - Expired or unknown: "This request has expired, so start the connection again in Gemini."
  - Failed: "This request was closed after 5 wrong codes, so start the connection again in Gemini."
  - Too many pending: "Too many requests are waiting for approval, so try again in 10 minutes."
  - Locked: "Approvals are locked after 20 wrong codes, so restart supergateway-gemini to try again."

  Escape every value you interpolate. The page uses system fonts, an input with `font-size: 16px` and a button with a `min-width`.
- [ ] **Step 7: Implement `createApp`.** In order:
  1. `app.set("trust proxy", 1)`.
  2. The request-log middleware (`req.path`, never `req.url`).
  3. `mcpAuthRouter({ provider, issuerUrl: publicUrl, resourceServerUrl: resourceUrl, scopesSupported: ["mcp"], clientRegistrationOptions: { clientSecretExpirySeconds: 0 } })`.
  4. `app.post("/approve", express.urlencoded({ extended: false }), provider.handleApprove)`.
  5. `app.all("/mcp", requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl), expectedResource: resourceUrl }), mcpHandler)`.

  No global body parser, because the proxy reads the raw body.
- [ ] **Step 8: Run `npm test && npm run check`.** Expected: PASS.
- [ ] **Step 9: Commit.**

### Task 3: Gateway child and /mcp proxy

**Files:**
- Create: `src/gateway/supergateway.ts`, `src/proxy/mcpProxy.ts`
- Test: `test/proxy/stripRoots.test.ts`, `test/e2e.test.ts`

**Interfaces:**
- Consumes: `createApp`, `GeminiOAuthProvider`, `StateFile` (Task 2), and `connectWithOAuth` (Task 2 helper).
- Produces:
  ```ts
  // supergateway.ts
  export type Gateway = { mcpUrl: URL; apiKey: string; child: ChildProcess; stop(): Promise<void> };
  export function startGateway(opts: { folder: string }): Promise<Gateway>; // resolves after GET /healthz returns 200, rejects after 15 s
  export function escapeConfigValue(value: string): string; // "$" → "$$"
  // mcpProxy.ts
  export function stripRoots(message: unknown): unknown;
  export function createMcpProxy(opts: { upstream: URL; apiKey: string }): express.RequestHandler;
  ```

- [ ] **Step 1: Write failing `stripRoots.test.ts`.**
  - An `initialize` message without `roots` returns with `capabilities.sampling` kept and no `roots`.
  - A `tools/call` message comes back deep-equal.
  - An array of messages is handled element by element.
  - Non-object input is returned unchanged.
  - `escapeConfigValue("a $HOME b") === "a $$HOME b"`.
- [ ] **Step 2: Write failing `e2e.test.ts`.**
  - Setup: create a temporary folder named `my project's $HOME dir` containing `hello.txt` with `hi`. Add a symlink `out.txt` that points to a file outside the folder. Start `startGateway`, then `createApp` with `createMcpProxy`, then run `connectWithOAuth`.
  - The MCP calls use `@modelcontextprotocol/sdk`'s `Client` with `StreamableHTTPClientTransport` and `requestInit.headers.Authorization`. Declare `capabilities: { roots: { listChanged: true } }`, as Gemini does.
  - `tools/list includes read_text_file and write_file`. Check the actual names in server-filesystem 2.4.2 and use the real ones.
  - `read hello.txt → "hi"`.
  - `write then read new.txt` round-trips.
  - `read out.txt → tool error`, and `read /etc/hosts → tool error`.
  - `tool call returns within 5 s`. This proves that `roots/list` was never sent and nothing waited on it.
  - `aborting a request mid-flight does not break the next one`. Abort a `fetch` POST with an `AbortController` after the response headers arrive, then make a successful `tools/call`.
  - `POST /mcp with an unknown mcp-session-id → 404`.
- [ ] **Step 3: Run `npm test`.** Expected: FAIL.
- [ ] **Step 4: Implement `startGateway`.**
  - Find a free port by listening on port 0 and closing.
  - Write a config file (mode 0600, in `fs.mkdtemp(os.tmpdir())`, deleted in `stop`) with: `host: "127.0.0.1"`, `port`, `healthEndpoint: "/healthz"`, and `mcpServers.files = { command: escapeConfigValue(process.execPath), args: [fsBin, "--confine-roots", folder].map(escapeConfigValue), outputTransport: "streamableHttp", stateful: true, path: "/mcp" }`. The URL is then `/mcp`. Verify the path with `--printConfig` and adjust if supergateway mounts it differently.
  - Spawn `process.execPath [sgBin, "--config", file]` with env `SUPERGATEWAY_API_KEY=<crypto.randomBytes(32) hex>`.
  - Resolve both bins with `createRequire(import.meta.url)` and each package's `bin` field.
  - Leave `sessionTimeout` unset for now. Task 5 measures it.
- [ ] **Step 5: Implement `createMcpProxy`.**
  - For `POST`, buffer the request body, parse it as JSON, apply `stripRoots` and re-serialize. If the body is not JSON, forward it unchanged and let supergateway reject it.
  - Forward with `node:http.request` to `upstream`, with only these headers: `content-type`, `accept`, `mcp-session-id`, `mcp-protocol-version`, `last-event-id`, plus `authorization: Bearer <apiKey>` and the new `content-length`.
  - Pipe the upstream response back: its status, plus `content-type`, `mcp-session-id`, `cache-control`.
  - On `req` `close` before the response ends, destroy the upstream request. On an upstream error, answer 502 `{"error":"gateway_unavailable"}` if the headers are not sent yet, and destroy the response otherwise.
  - Unknown session: if supergateway returns something other than 404, map that case to 404 here, and add a comment that says why.
- [ ] **Step 6: Run `npm test && npm run check`.** Expected: PASS. Then run `pgrep -fl supergateway`. Expected: no leftover processes after the tests.
- [ ] **Step 7: Commit.**

### Task 4: Tunnel and CLI

**Files:**
- Create: `src/tunnel/ngrok.ts`, `src/cli/args.ts`, `src/cli/preflight.ts`, `src/cli/main.ts`
- Test: `test/tunnel/ngrokLog.test.ts`, `test/cli/args.test.ts`, `test/cli/preflight.test.ts`, `test/fixtures/ngrok/*.jsonl`

**Interfaces:**
- Consumes: `startGateway`, `createMcpProxy`, `createApp`, `GeminiOAuthProvider`, `StateFile`.
- Produces:
  ```ts
  // ngrok.ts
  export type NgrokLogEvent = { kind: "url"; url: string } | { kind: "error"; message: string };
  export function parseNgrokLogLine(line: string): NgrokLogEvent | undefined;
  export function startNgrok(opts: { port: number; domain?: string }): Promise<{ publicUrl: URL; child: ChildProcess }>; // rejects after 20 s or on the first error event
  // args.ts
  export type CliArgs = { kind: "run"; folder: string; domain?: string } | { kind: "help" };
  export function parseCliArgs(argv: string[]): CliArgs; // throws Error with the usage text on bad input
  // preflight.ts
  export type Problem = { what: string; fix: string };
  export function checkNode(version: string): Problem | undefined; // under 20 → problem
  export function checkNgrokConfig(output: { exitCode: number | null; text: string }): Problem | undefined; // from `ngrok config check`
  export async function preflight(folder: string): Promise<Problem[]>; // node, ngrok on PATH, authtoken, folder, port 8000
  ```

- [ ] **Step 1: Capture fixtures.** Run `ngrok http 127.0.0.1:9 --log stdout --log-format json` for about 3 seconds, save the `started tunnel` line, and stop ngrok. This opens a public tunnel to a closed port, and that is acceptable for 3 seconds. Save an error line from `ngrok http 9 --authtoken invalid --log stdout --log-format json`. Hand-write an `ERR_NGROK_108` line in the same shape and name it `session-limit.jsonl`.
- [ ] **Step 2: Write failing tests.**
  - `parseNgrokLogLine(startedLine) → { kind: "url", url: "https://…" }`.
  - The error fixtures return `{ kind: "error" }`, and the message contains `ERR_NGROK_`.
  - An unrelated line → `undefined`. Non-JSON → `undefined`.
  - `checkNode("v18.19.0")` returns a problem whose `fix` contains "https://nodejs.org". `checkNode("v20.0.0")` returns `undefined`.
  - `checkNgrokConfig({ exitCode: 1, text: "..." })` returns a problem whose `fix` is "ngrok config add-authtoken <your token from https://dashboard.ngrok.com/get-started/your-authtoken>".
  - `preflight` on a folder that does not exist returns a problem whose `what` names the path.
  - `parseCliArgs(["./x"])` gives `{ kind: "run", folder: "./x" }`. `["./x", "--domain", "a.ngrok-free.app"]` sets `domain`. `["--help"]` gives `help`. `[]` throws an error that contains "Usage: supergateway-gemini <folder> [--domain <name>.ngrok-free.app]".
- [ ] **Step 3: Run `npm test`.** Expected: FAIL.
- [ ] **Step 4: Implement `ngrok.ts`.**
  - Spawn `ngrok http 127.0.0.1:<port> --log stdout --log-format json [--url https://<domain>]`.
  - Read stdout line by line.
  - On `ENOENT`, reject with "ngrok is not installed. Install it from https://ngrok.com/download, then run: ngrok config add-authtoken <token>".
- [ ] **Step 5: Implement `main.ts`** with a `#!/usr/bin/env node` shebang. Steps, in order:
  1. Parse the args.
  2. Run `preflight`. If it reports problems, print each as `✗ <what>` followed by `  Fix: <fix>`, then exit 1 before any child process starts. The port problem reads "Port 8000 is in use. Stop the other process, then start again."
  3. `fs.realpathSync` the folder.
  4. `startNgrok`, then `startGateway`.
  5. `StateFile.load(~/.supergateway-gemini/state.json, publicUrl.origin)`.
  6. Create the provider with an `onNotice` that prints `[HH:MM:SS] Gemini (<redirectHost>) asks to connect. Approval code: 1234 5678`.
  7. `createApp({ ..., log: console.log }).listen(8000, "127.0.0.1")`.
  8. Print:
     ```
     supergateway-gemini is running.
     Folder: <abs folder>
     Paste this URL into Gemini Developer Mode, under Create new, as the MCP Server URL:
       <publicUrl>/mcp
     Leave Client ID and Client secret empty.
     ```
     Without `--domain`, also print: "This URL changes each time you start, so claim a free static domain at https://dashboard.ngrok.com/domains and pass it with --domain."

  Shutdown: on SIGINT or SIGTERM, stop the gateway, kill ngrok, close the server and exit 0. If any child exits unexpectedly, print which one and its last stderr line, stop the rest, and exit 1. On a startup failure, stop whatever already started before you exit 1.
- [ ] **Step 6: Run `npm test && npm run check && npm run build`.** Then run `node dist/cli/main.js /tmp` (an existing folder) and expect the "running" block. Press Ctrl+C, then run `pgrep -fl "ngrok http|supergateway"` and expect no output.
- [ ] **Step 7: Commit.**

### Task 5: Live Gemini test (milestone gate)

The user runs this task with the agent. It has no new code unless a finding requires a fix.

- [ ] **Step 1:** Start `node dist/cli/main.js <a scratch folder with a test file>`. The user opens gemini.google.com/devmode, clicks Create new, pastes the URL, and clicks Next. Then the user clicks through ngrok's warning, enters the code, and approves.
- [ ] **Step 2:** In a chat with the custom app, the user asks Gemini to list the folder, read the test file, and add a line to it. Confirm the edit on disk. Record in the request log: the paths, statuses, whether `GET /mcp` and `DELETE /mcp` happen, and the time between turns.
- [ ] **Step 3:** If a step fails and the project cannot change it, stop here. Write the findings into `README.md` under "Status", report them to the user, and do not start Task 6.
- [ ] **Step 4:** Choose `sessionTimeout` from the time measured between turns. Use 30 minutes if Gemini reuses sessions across turns, and leave it unset otherwise. Add it to the config in `startGateway`, then commit.

### Task 6: Restart check and README

**Files:**
- Create: `README.md`

- [ ] **Step 1:** With a static domain (`--domain`), restart the CLI and send Gemini another request in the same chat. Expected: no new approval prompt, and Gemini starts a new session after the 404 (visible in the log as an `initialize`). If Gemini does not recover, stop and report to the user. Proxy session handling would be a new decision.
- [ ] **Step 2: Write `README.md`** with these sections:
  - Requirements: Node 20, an ngrok account with its authtoken, the free static domain, and Gemini eligibility (18 or over, in the US, a personal account, History on, English).
  - Start: `npm install && npm run build && node dist/cli/main.js <folder> --domain <name>.ngrok-free.app`, or `npm link`.
  - Connect: the Developer Mode steps, ngrok's warning page, the approval code, and Gemini's confirmation cards for writes.
  - What Gemini can do: read, write, edit and search files in the folder. It cannot run commands.
  - Stop and remove access: Ctrl+C. Delete `~/.supergateway-gemini/state.json` to remove every grant.
  - Status: the results from Task 5.

  Follow the user's ste100 rule for procedures.
- [ ] **Step 3:** Run `npm test && npm run check`. Expected: PASS. Then commit.
