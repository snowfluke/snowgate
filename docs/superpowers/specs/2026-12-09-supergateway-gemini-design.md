# supergateway-gemini design

Date: 2026-12-09
Status: draft, waiting for approval

## Intent

A person types one command, pastes the URL it prints into the Gemini web app, and Gemini can then read and edit files in one folder on their computer. The project has two purposes: to test whether the Gemini web app can work with local files through supergateway, and to give other people a short onboarding path to the same setup.

## Goals

- One command starts everything and prints the URL to paste into Gemini.
- Gemini can list, read, search, write and edit files inside one folder, and nothing outside it.
- Only the person at the terminal can approve a connection.
- With an ngrok static domain, a restart does not require the user to add the app in Gemini again or approve it again. The OAuth grants persist. MCP sessions do not persist: supergateway answers an old `mcp-session-id` with 404, and the MCP spec requires the client to start a new session after a 404. The manual test checks that Gemini does so.
- The README takes a new user from nothing to a working connection.

## Non-goals

- Running shell commands. The filesystem server has no shell tool, and this project does not add one.
- More than one person per running instance.
- Publishing to npm. That is a separate decision for the user.
- Tunnels other than ngrok (Tailscale Funnel, cloudflared) in this version.
- Changes to supergateway itself.

## Anti-goals

These outcomes would make the project a failure even if Gemini connects:

- Anyone who learns the URL can read or change files.
- Tokens, secrets or approval codes appear in logs.
- Users need a Cloudflare account, a domain, or a dashboard setup beyond ngrok's free tier.

## Constraints

### Gemini web app

Sources: Google's Connected Apps docs (developers.google.com/connected-apps/mcp, /oauth, /dev-mode), the Gemini Apps help page (support.google.com/gemini/answer/17209137), and a logging probe run against the Developer Mode form on 2026-12-09.

| Fact | Source |
|---|---|
| Transport is Streamable HTTP only. Legacy SSE is not supported. A 405 on `GET /mcp` is allowed. | Google docs |
| Protocol version is `2025-11-25`, sent in `initialize` and in the `mcp-protocol-version` header. It is the legacy session protocol, not 2026-07-28. | probe and Google docs |
| The `initialize` request declares `roots` and `sampling` capabilities. | probe |
| Request order: `HEAD /mcp`, `GET /.well-known/oauth-protected-resource/mcp`, `GET /.well-known/oauth-authorization-server`, `POST /mcp` with `initialize` and no token, `POST /register`, then the browser opens `/authorize`. | probe |
| Gemini registers itself with Dynamic Client Registration when the metadata has a `registration_endpoint`, so the user pastes only the URL. | probe |
| Registration body: `token_endpoint_auth_method: client_secret_post`, `grant_types: [authorization_code, refresh_token]`, and six redirect URIs: `https://oauth-redirect{,-sandbox,-test}.googleusercontent.com/{r,a}/user_bound_custom-mcp-<hex>`. | probe |
| `/authorize` uses `redirect_uri` `https://oauth-redirect.googleusercontent.com/r/...`, `code_challenge_method=S256`, `scope` copied from `scopes_supported`, and `resource=<base>/mcp`. | probe |
| Gemini wants the same refresh token back on refresh, without rotation. | Google OAuth doc |
| Gemini asks the user to confirm tools that write. It reads `readOnlyHint` and `destructiveHint`. | Google docs |
| Users must be 18 or over, in the US, use a personal Google account, have History on, and use English. Custom apps can be added only on the web. | help page |

### ngrok

- On the free tier, ngrok shows a warning page in the browser before it shows `/authorize`. The user clicks "Visit Site" once. Inferred from the probe: the `/authorize` request arrived with `sec-fetch-site: same-origin` and an ngrok cookie. Server-to-server requests from Google (user agents `Google` and `OpenAuth`) reached the probe directly.
- `ngrok http <port>` on this account gave a random URL. A static URL needs the free static domain that each ngrok account can claim in its dashboard, passed as `--url`.
- The ngrok CLI and an authtoken must be installed first.

### supergateway 4.4.0

- It accepts clients only with a static key (`--apiKey`). It has no OAuth. Verified in the package source.
- Stateless mode starts a new child server for every request (`dist/gateways/statelessRequest.js:44`). Stateful mode (`--stateful`) keeps one child per session, which suits the `2025-11-25` session protocol that Gemini uses.
- Its 401 response carries only `realm="supergateway"`, so it cannot direct Gemini to OAuth metadata.

### Filesystem server 2.4.2

- Roots from a 2025-era client replace the folder given on the command line. `--confine-roots` keeps roots inside that folder.
- After `initialized`, a client that declares `roots` receives a `roots/list` request, and every tool call waits until it gets an answer (`dist/server.js`, the roots barrier). The server can send that request only on a `GET /mcp` stream. Gemini may never open one, because Google allows a 405 there. Then each tool call would wait for the SDK request timeout (60 seconds by default, unverified).
- Gemini's roots name nothing on the user's disk, so they carry no useful information here.

### MCP SDK 1.32.2

- supergateway pins this version. It has `mcpAuthRouter`, which serves the metadata, authorize, token, register and revoke endpoints, validates PKCE and checks client authentication. Its `requireBearerAuth` returns the 401 with `resource_metadata`. We implement only the `OAuthServerProvider` interface: client store, authorize, code exchange, refresh and token verification.

## Approaches

| | A. OAuth layer in this project | B. Cloudflare Tunnel with Cloudflare Access |
|---|---|---|
| Auth code we own | The provider (storage, approval page) on top of the SDK router | None |
| User needs | Node and a free ngrok account | A Cloudflare account, a domain on Cloudflare, cloudflared, and Access setup in the dashboard |
| Evidence it works with Gemini | Probe flow up to `/authorize` | One blog post |

The user chose A. B fails the anti-goal on setup cost. I dropped ngrok's built-in OAuth action because it handles browser logins and does not publish the OAuth metadata that MCP clients read.

## Design

### Processes

```
Gemini ──https──> ngrok ──> supergateway-gemini 127.0.0.1:8000 ──> supergateway 127.0.0.1:<free port> ──> server-filesystem <folder>
                            (OAuth + /mcp proxy)                     (--stateful, --apiKey <internal>)     (--confine-roots)
```

- `supergateway-gemini` starts ngrok first and reads the public URL from ngrok's JSON log line `started tunnel`. The SDK router needs that URL as its issuer before it can serve.
- supergateway runs from the pinned dependency's bin with `node`, not through `npx -y`. Flags: `--stdio "<node> <server-filesystem bin> --confine-roots <folder>"`, `--outputTransport streamableHttp`, `--stateful`, `--host 127.0.0.1`, `--port <free port>`, `--apiKey <internal key>`. The internal key is random for each start and never leaves the machine.
- When any child exits, the whole process exits with an error. Ctrl+C stops all three.
- Supported systems: macOS and Linux. Windows is not supported in this version, because it handles process spawning, signals and file modes differently.

### Command

```
supergateway-gemini <folder> [--domain <name>.ngrok-free.app]
```

- `<folder>` is required, must exist, and is resolved to an absolute path.
- `--domain` passes `--url https://<domain>` to ngrok. Without it, the URL is random and Gemini needs the app added again after each restart. The command says so when `--domain` is missing.
- On start, it prints the folder, the URL `https://<host>/mcp` to paste into Gemini, and the next step.

### OAuth provider

- **Metadata:** the SDK router serves the authorization server metadata at `/.well-known/oauth-authorization-server`, with `registration_endpoint`, `code_challenge_methods_supported: [S256]` and `scopes_supported: [mcp]`. The protected resource metadata is served at `/.well-known/oauth-protected-resource/mcp` with `resource: <base>/mcp`, the path the probe saw.
- **Registration:** accept a client only when every redirect URI matches `^https://oauth-redirect(-sandbox|-test)?\.googleusercontent\.com/[ra]/[A-Za-z0-9_-]+$`. Store at most 20 clients and drop the oldest beyond that. Open registration is safe because the approval code, not registration, protects access.
- **Approval:** the authorize step creates an approval request, prints an 8-digit code in the terminal, and renders a page with one code input. `POST /approve` checks the code. On success it issues an authorization code and redirects to `redirect_uri?code=...&state=...`.
- **Approval limits:** at most 3 requests can be pending at once. A new request beyond that is refused with a page that says to try again in 10 minutes. After 20 failed attempts across all requests, the process stops accepting approvals until it restarts, and the terminal says so. Each terminal line shows the time and the client's redirect host, so the user can match a code to the connection they started. The odds that one request is guessed are 5 / 10^8 = 5 × 10^-8, and the global limit allows 20 guesses in total before a restart.
- **Tokens:** access tokens are random, last 1 hour, and are bound to `<base>/mcp`. Refresh tokens are random, are not rotated, and expire 30 days after last use. Every token is stored as its SHA-256 hash.
- **Token auth:** `client_secret_post`, as the probe showed. `client_secret_basic` is also accepted, because the SDK supports both.
- **Resource check:** when `resource` is present on authorize or token requests, it must equal `<base>/mcp`.

### State machines

Approval request

| From | To | Actor | Guard |
|---|---|---|---|
| (none) | pending | Gemini, by opening `/authorize` | client registered and `redirect_uri` registered for it |
| pending | approved | browser user, by submitting the code | code matches, under 5 failed attempts, under 10 minutes old |
| pending | pending | browser user, by submitting a wrong code | attempts after this one are under 5 |
| pending | failed | browser user, by submitting a wrong code | this is the 5th failed attempt |
| pending | expired | clock | 10 minutes since creation |

Terminal states: approved (it issues one authorization code), failed and expired.

Authorization code

| From | To | Actor | Guard |
|---|---|---|---|
| (none) | issued | approval request moving to approved | none |
| issued | redeemed | Gemini, at the token endpoint | same client, same `redirect_uri`, PKCE verifier matches, under 5 minutes old |
| issued | expired | clock | 5 minutes since issue |
| redeemed | redeemed | Gemini, a second exchange | always rejected, and every token issued from the code is revoked |

Terminal states: redeemed and expired.

Refresh token (each access token expires after 1 hour, or with its refresh token)

| From | To | Actor | Guard |
|---|---|---|---|
| (none) | active | redeeming an authorization code | none |
| active | active | Gemini, refreshing | same client and unexpired. Returns a new access token and the same refresh token, and resets the 30-day expiry. |
| active | revoked | Gemini at `/revoke` (sent when the user removes the app), or the user deleting the state file | client matches |
| active | expired | clock | 30 days without use |

Terminal states: revoked and expired. The code rejects any transition these tables do not list.

### State file

`~/.supergateway-gemini/state.json` is created with mode 0600. It holds registered clients, refresh token hashes and access token hashes, under a key for each issuer URL, so a random ngrok URL does not reuse a static domain's grants. Approval requests and authorization codes stay in memory only, because they live at most 10 minutes. Deleting the file disconnects every Gemini app on the next request.

### /mcp proxy

- `requireBearerAuth` checks the token first. Without a valid token, `HEAD`, `GET`, `POST` and `DELETE` on `/mcp` all get a 401 with `WWW-Authenticate: Bearer resource_metadata="<base>/.well-known/oauth-protected-resource/mcp"`.
- With a valid token, it forwards the method, the body, and the `content-type`, `accept`, `mcp-session-id`, `mcp-protocol-version` and `last-event-id` headers to supergateway. It replaces `Authorization` with the internal key.
- It streams the response back without buffering, so `text/event-stream` responses work, and it passes back the status, `content-type` and `mcp-session-id`.
- It removes `capabilities.roots` from the `initialize` request body before it forwards the request. The filesystem server then never sends `roots/list`, and the folder from the command line is the only boundary. `--confine-roots` stays as a second guard. This is the only change the proxy makes to a body.

### Logging

The log has one line per request: method, path without its query string, status and duration. It never contains tokens, codes, secrets or request bodies. Approval codes appear in the terminal only, as the line the user reads.

### Packaging

- TypeScript compiled with `tsc` to `dist/`. Node refuses to strip types under `node_modules`, so a build step is needed for `npx` use.
- Node 20 or later, the same as supergateway.
- Pinned dependencies: `supergateway@4.4.0`, `@modelcontextprotocol/server-filesystem@2.4.2`, `@modelcontextprotocol/sdk@1.32.2`, `express` (the SDK router needs it).
- bin `supergateway-gemini`. Until it is published, run it with `npm install && npm run build && node dist/cli.js <folder>`, or install it with `npm link`.

### Source layout

Folders by feature: `src/cli/` (arguments, startup order, output), `src/oauth/` (provider, approval page, state machines, state file), `src/proxy/` (`/mcp` forwarding), `src/gateway/` (supergateway child), `src/tunnel/` (ngrok child and URL parsing).

### Build order

1. The smallest end-to-end path: OAuth provider, proxy and gateway, started by hand with ngrok. Then a live test with the user in Gemini Developer Mode: approve, then ask Gemini to list a folder and edit a file.
2. If step 1 fails at a step that the project cannot change, such as Gemini refusing the token response or ngrok blocking Google, stop. Write the findings in the README and report them to the user. Do not build workarounds without a new decision.
3. Then the CLI, the state file, the restart check, the automated tests and the README.

### Checks

- An end-to-end test with `node:test` starts the server on `http://127.0.0.1:<port>` without ngrok. A scripted client then registers, opens authorize, reads the approval code through a test hook, approves, exchanges the code with PKCE, sends `initialize`, `tools/list` and `read_file` on a temporary folder, and refreshes the token.
- Failure cases go through the same HTTP interface: a redirect URI outside the allowlist, five wrong codes, a reused authorization code, an expired token, a missing token (a 401 with `resource_metadata`), and a `read_file` outside the folder.
- Manual test with the user: add the app in Gemini Developer Mode, approve it, ask Gemini to list and edit a file, then restart with `--domain` and check that Gemini still works.

### README

The README covers prerequisites (Node 20, an ngrok account and authtoken, the free static domain, and Gemini eligibility), the command, what the user sees (ngrok's warning page, the approval code, and Gemini's confirmation cards), how to stop the server and remove access, and what Gemini can and cannot do.

## Decided

The user decided:

- approach A
- the project name `supergateway-gemini`
- this folder as the repository

Claude decided these, and the user can change them:

- TypeScript on Node
- only the filesystem server, with no shell
- ngrok as the only tunnel
- `--domain` for a static URL
- an 8-digit approval code typed in the browser, with limits of 3 pending requests and 20 failed attempts
- removing `roots` from `initialize`
- macOS and Linux only
- the build order, which stops if the live test fails at a step the project cannot change
- persistent grants but not persistent sessions after a restart
- a state file at `~/.supergateway-gemini/state.json`
- token lifetimes of 1 hour (access), 30 days (refresh), 5 minutes (authorization code) and 10 minutes (approval)
- `--confine-roots`
- no npm publish

## Left to the builder

- How to find a free port for supergateway.
- The wording of the approval page, following the user's UI copy rules.
- How to detect a busy port 8000 and report it.
- `sessionTimeout` for supergateway. Measure what Gemini does between turns before choosing.
- Whether `GET /mcp` streams or returns 405. Pass through whatever supergateway does.
- What supergateway returns for an unknown `mcp-session-id`. Verify that it is a 404. If it is not, map it to 404 in the proxy.

## Open risks

- The probe stopped at `/authorize`. The token exchange, the first authenticated `initialize`, and tool calls through ngrok have not been seen yet.
- Unknown whether Gemini sends `HEAD /mcp` with a token after it connects. supergateway may answer `HEAD` with 404 or 405.
- Unknown how long Gemini keeps one MCP session open, and whether it sends `DELETE`.
- ngrok's free tier has request limits. A long coding session may reach them. Unverified.

## Addendum 2026-12-09: Cloudflare Tunnel option

The user owns `awala.my.id` on Cloudflare and asked for Cloudflare. ngrok stays the default, because most people have no domain on Cloudflare. Cloudflare replaces only the tunnel. The OAuth layer stays, because Cloudflare Access needs more dashboard setup and has no tested Gemini flow.

Commands:

```
supergateway-gemini setup-cloudflare <hostname>        # one time; changes DNS, so it is its own command
supergateway-gemini <folder> --cloudflare <hostname>   # instead of --domain
```

- `setup-cloudflare`: check that `cloudflared` is installed. Run `cloudflared tunnel login` when `~/.cloudflared/cert.pem` is missing; it opens the browser. Create the tunnel `supergateway-gemini` when it does not exist. Run `cloudflared tunnel route dns supergateway-gemini <hostname>` without `--overwrite-dns`, so an existing record stops the setup instead of being replaced. Print each step before it runs, and print the start command at the end.
- `--cloudflare <hostname>`: run `cloudflared tunnel --no-autoupdate --output json run --url http://127.0.0.1:8000 supergateway-gemini`. The public URL is `https://<hostname>`. Ready when the log reports a registered tunnel connection. `--loglevel` stays `info`, because `debug` logs request headers.
- `--domain` and `--cloudflare` cannot be used together.
- Preflight for `--cloudflare` checks that `cloudflared` is installed and that the tunnel exists, with the fix "Run: supergateway-gemini setup-cloudflare <hostname>".
- Risk: Bot Fight Mode or a WAF rule on the zone may challenge Google's server requests (user agent `Google`). The live test shows it.
