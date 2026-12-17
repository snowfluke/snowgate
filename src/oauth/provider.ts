// The OAuth authorization server that Gemini talks to. The MCP SDK's router
// handles the protocol (metadata, PKCE check, client authentication); this
// provider decides who gets in: only someone who types the code that the
// terminal shows.
//
// Authorization code (in memory only, it lives 5 minutes):
//   (none)   → issued    an approval request is approved
//   issued   → redeemed  token exchange: same client, same redirect_uri, PKCE ok, < 5 min
//   issued   → expired   5 minutes after issue
//   redeemed → redeemed  a second exchange: rejected, and its tokens are revoked
// Refresh token (in the state file):
//   (none) → active   a code is redeemed
//   active → active   refresh: same client, used within 30 days; same token comes back
//   active → revoked  /revoke, the person deletes the state file, or its client is replaced
//   active → expired  30 days without use
// An active grant is unused until /mcp first accepts one of its access tokens.
//
// Client slot (at most MAX_CLIENTS; a registration that needs a slot replaces
// one, and the replaced client's tokens are revoked):
//   no_grant   no active grant: never approved, or every grant expired   → replaced first, oldest first
//   abandoned  every grant unused, the last one older than UNUSED_GRANT_MS → replaced next, oldest first
//   new        a grant unused, younger than UNUSED_GRANT_MS               → never replaced
//   in_use     a grant used on /mcp                                        → never replaced
// When no slot can be replaced, the registration is refused.
import crypto from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { Approvals, type ApprovalNotice } from "./approvals.ts";
import { approvalForm, closedPage, wrongCodeNotice } from "./approvalPage.ts";
import type { IssuerState, StateFile } from "./stateFile.ts";

export const CODE_TTL_MS = 5 * 60_000;
export const ACCESS_TTL_S = 3600;
export const REFRESH_IDLE_TTL_MS = 30 * 24 * 3600 * 1000;
export const MAX_CLIENTS = 20;
// Gemini calls /mcp right after it gets a token. A grant unused for longer
// than one access token lives was given up, most likely because Gemini said
// "Account linking is required" (issue #15).
//
// ponytail: "right after" rests on one log in issue #15. If a connected Gemini
// ever waits longer before its first /mcp call, raise this value.
export const UNUSED_GRANT_MS = ACCESS_TTL_S * 1000;
export const SCOPE = "mcp";

// Gemini's redirect URIs, as Google's Connected Apps OAuth doc lists them and
// as the probe saw them. Any other redirect could leak a code to a stranger.
export const GOOGLE_REDIRECT_URI = /^https:\/\/oauth-redirect(-sandbox|-test)?\.googleusercontent\.com\/[ra]\/[A-Za-z0-9_-]+$/;
const NOT_A_DIGIT = /\D/g;
const TRAILING_SLASH = /\/$/;

type AuthorizationCode = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  issuedAt: number;
  redeemed: boolean;
  refreshHash?: string;
};

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function newToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export class GeminiOAuthProvider implements OAuthServerProvider {
  readonly resourceUrl: URL;
  readonly #state: StateFile;
  readonly #now: () => number;
  readonly #approvals: Approvals;
  readonly #onNotice: (n: ApprovalNotice) => void;
  readonly #codes = new Map<string, AuthorizationCode>();

  constructor(opts: { state: StateFile; resourceUrl: URL; now: () => number; onNotice: (n: ApprovalNotice) => void }) {
    this.resourceUrl = opts.resourceUrl;
    this.#state = opts.state;
    this.#now = opts.now;
    this.#onNotice = opts.onNotice;
    this.#approvals = new Approvals({ now: opts.now, onNotice: opts.onNotice });
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId) => this.#state.get().clients.find((c) => c.client_id === clientId),
      registerClient: (client) => this.#registerClient(client as OAuthClientInformationFull),
    };
  }

  #registerClient(client: OAuthClientInformationFull): OAuthClientInformationFull {
    if (client.redirect_uris.length === 0 || !client.redirect_uris.every((uri) => GOOGLE_REDIRECT_URI.test(String(uri)))) {
      throw new InvalidClientMetadataError("Only the Gemini web app's redirect URIs are accepted");
    }
    if (client.token_endpoint_auth_method !== undefined && client.token_endpoint_auth_method !== "client_secret_post") {
      throw new InvalidClientMetadataError("token_endpoint_auth_method must be client_secret_post");
    }
    // Registration is open to anyone with the URL, so it must never push out a
    // client that Gemini may still use: that would disconnect the person.
    let state = this.#state.get();
    const clients = [...state.clients, client];
    while (clients.length > MAX_CLIENTS) {
      const others = clients.filter((c) => c !== client);
      const victim =
        others.find((c) => this.#slotOf(state, c.client_id) === "no_grant") ??
        others.find((c) => this.#slotOf(state, c.client_id) === "abandoned");
      if (!victim) {
        this.#onNotice({ kind: "clients_full", at: new Date(this.#now()) });
        throw new InvalidClientMetadataError(
          `${MAX_CLIENTS} apps are already connected. To connect a new one, the owner can delete the state file and approve again.`,
        );
      }
      clients.splice(clients.indexOf(victim), 1);
      state = {
        ...state,
        refreshTokens: state.refreshTokens.filter((t) => t.clientId !== victim.client_id),
        accessTokens: state.accessTokens.filter((t) => t.clientId !== victim.client_id),
      };
    }
    this.#save({ ...state, clients });
    return client;
  }

  #slotOf(state: IssuerState, clientId: string): "no_grant" | "abandoned" | "new" | "in_use" {
    const now = this.#now();
    const active = state.refreshTokens.filter((t) => t.clientId === clientId && now - t.lastUsedAt <= REFRESH_IDLE_TTL_MS);
    if (active.length === 0) return "no_grant";
    if (active.some((t) => t.usedOnMcpAt !== null)) return "in_use";
    return active.every((t) => now - t.lastUsedAt > UNUSED_GRANT_MS) ? "abandoned" : "new";
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.#checkResource(params.resource);
    const scopes = params.scopes === undefined || params.scopes.length === 0 ? [SCOPE] : params.scopes;
    if (scopes.some((s) => s !== SCOPE)) throw new InvalidScopeError(`Only the "${SCOPE}" scope exists`);

    const opened = this.#approvals.open({
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      scopes,
      ...(params.state === undefined ? {} : { state: params.state }),
      ...(params.resource === undefined ? {} : { resource: params.resource }),
    });
    sendPageHeaders(res);
    if (opened.kind === "opened") {
      res.status(200).send(approvalForm({ requestId: opened.request.id }));
    } else {
      res.status(429).send(closedPage(opened.kind));
    }
  }

  // POST /approve, the form on the approval page.
  readonly handleApprove: RequestHandler = (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const requestId = typeof body.request_id === "string" ? body.request_id : "";
    // The terminal prints the code as "1234 5678", so spaces are allowed.
    const code = typeof body.code === "string" ? body.code.replace(NOT_A_DIGIT, "") : "";
    const result = this.#approvals.submit(requestId, code);
    sendPageHeaders(res);

    switch (result.kind) {
      case "approved": {
        const { request } = result;
        const authorizationCode = newToken();
        this.#codes.set(sha256(authorizationCode), {
          clientId: request.clientId,
          redirectUri: request.redirectUri,
          codeChallenge: request.codeChallenge,
          scopes: request.scopes,
          issuedAt: this.#now(),
          redeemed: false,
        });
        const target = new URL(request.redirectUri);
        target.searchParams.set("code", authorizationCode);
        if (request.state !== undefined) target.searchParams.set("state", request.state);
        res.redirect(302, target.href);
        return;
      }
      case "wrong_code":
        res.status(200).send(approvalForm({ requestId, notice: wrongCodeNotice(result.attemptsLeft) }));
        return;
      case "unknown":
        res.status(400).send(closedPage("expired"));
        return;
      case "expired":
      case "failed":
        res.status(400).send(closedPage(result.kind));
        return;
      case "locked":
        res.status(429).send(closedPage("locked"));
        return;
    }
  };

  async challengeForAuthorizationCode(_client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const entry = this.#codes.get(sha256(authorizationCode));
    if (!entry) throw new InvalidGrantError("Unknown or expired authorization code");
    return entry.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    this.#sweepCodes();
    const entry = this.#codes.get(sha256(authorizationCode));
    if (!entry) throw new InvalidGrantError("Unknown or expired authorization code");
    if (entry.redeemed) {
      // A code used twice may have been stolen: cut off what the first use got.
      if (entry.refreshHash) this.#revokeRefresh(entry.refreshHash);
      throw new InvalidGrantError("Authorization code was already used");
    }
    if (entry.clientId !== client.client_id) throw new InvalidGrantError("Authorization code was issued to another client");
    if (redirectUri !== entry.redirectUri) throw new InvalidGrantError("redirect_uri does not match the authorization request");
    this.#checkResource(resource);

    entry.redeemed = true;
    const refreshToken = newToken();
    entry.refreshHash = sha256(refreshToken);
    const state = this.#state.get();
    state.refreshTokens.push({
      hash: entry.refreshHash,
      clientId: client.client_id,
      scopes: entry.scopes,
      resource: this.resourceUrl.href,
      lastUsedAt: this.#now(),
      usedOnMcpAt: null,
    });
    return this.#issueAccess(state, client.client_id, entry.scopes, entry.refreshHash, refreshToken);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    _scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    this.#checkResource(resource);
    const state = this.#state.get();
    const hash = sha256(refreshToken);
    const stored = state.refreshTokens.find((t) => t.hash === hash);
    if (!stored || stored.clientId !== client.client_id) throw new InvalidGrantError("Unknown refresh token");
    if (this.#now() - stored.lastUsedAt > REFRESH_IDLE_TTL_MS) {
      this.#revokeRefresh(hash);
      throw new InvalidGrantError("Refresh token expired after 30 days without use");
    }
    // Google asks servers not to rotate refresh tokens, so the same one comes back.
    stored.lastUsedAt = this.#now();
    return this.#issueAccess(state, client.client_id, stored.scopes, hash, refreshToken);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const hash = sha256(token);
    const stored = this.#state.get().accessTokens.find((t) => t.hash === hash);
    if (!stored) throw new InvalidTokenError("Unknown access token");
    // Checked here as well as in the SDK middleware, which uses the wall clock.
    if (stored.expiresAt <= this.#now()) throw new InvalidTokenError("Access token has expired");
    // Only /mcp verifies access tokens. The first use marks the grant as in use,
    // and the file is written only then, not on every request.
    const state = this.#state.get();
    const grant = state.refreshTokens.find((t) => t.hash === stored.refreshHash);
    if (grant && grant.usedOnMcpAt === null) {
      grant.usedOnMcpAt = this.#now();
      this.#save(state);
    }
    return {
      token,
      clientId: stored.clientId,
      scopes: stored.scopes,
      expiresAt: Math.floor(stored.expiresAt / 1000),
      resource: new URL(stored.resource),
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const hash = sha256(request.token);
    const state = this.#state.get();
    const refresh = state.refreshTokens.find((t) => t.hash === hash && t.clientId === client.client_id);
    if (refresh) {
      this.#revokeRefresh(hash);
      return;
    }
    const accessTokens = state.accessTokens.filter((t) => !(t.hash === hash && t.clientId === client.client_id));
    this.#save({ ...state, accessTokens });
  }

  #issueAccess(state: IssuerState, clientId: string, scopes: string[], refreshHash: string, refreshToken: string): OAuthTokens {
    const accessToken = newToken();
    state.accessTokens.push({
      hash: sha256(accessToken),
      clientId,
      scopes,
      resource: this.resourceUrl.href,
      expiresAt: this.#now() + ACCESS_TTL_S * 1000,
      refreshHash,
    });
    this.#save(state);
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_S,
      refresh_token: refreshToken,
      scope: scopes.join(" "),
    };
  }

  #revokeRefresh(refreshHash: string): void {
    const state = this.#state.get();
    this.#save({
      ...state,
      refreshTokens: state.refreshTokens.filter((t) => t.hash !== refreshHash),
      accessTokens: state.accessTokens.filter((t) => t.refreshHash !== refreshHash),
    });
  }

  // Drops expired access tokens on every write so the file does not grow.
  #save(state: IssuerState): void {
    const now = this.#now();
    this.#state.save({ ...state, accessTokens: state.accessTokens.filter((t) => t.expiresAt > now) });
  }

  #sweepCodes(): void {
    const now = this.#now();
    for (const [hash, entry] of this.#codes) {
      if (now - entry.issuedAt > CODE_TTL_MS) this.#codes.delete(hash);
    }
  }

  #checkResource(resource: URL | undefined): void {
    if (resource !== undefined && resource.href.replace(TRAILING_SLASH, "") !== this.resourceUrl.href.replace(TRAILING_SLASH, "")) {
      throw new InvalidTargetError(`This server only issues tokens for ${this.resourceUrl.href}`);
    }
  }
}

function sendPageHeaders(res: Response): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  res.setHeader("X-Frame-Options", "DENY");
}
