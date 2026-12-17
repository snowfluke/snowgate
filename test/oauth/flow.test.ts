import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startTestApp, type TestApp } from "../helpers/testApp.ts";
import {
  authorizeAndApprove,
  authorizeUrl,
  connectWithOAuth,
  exchangeCode,
  GEMINI_REDIRECT,
  registerClient,
  registerGemini,
  requestIdFrom,
  submitCode,
  tokenRequest,
  type Tokens,
} from "../helpers/oauthClient.ts";

async function withApp(fn: (app: TestApp) => Promise<void>, opts?: Parameters<typeof startTestApp>[0]) {
  const app = await startTestApp(opts);
  try {
    await fn(app);
  } finally {
    await app.close();
  }
}

function mcp(app: TestApp, token?: string, method = "POST"): Promise<Response> {
  return fetch(new URL("/mcp", app.base), {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test("HEAD /mcp without a token → 401 pointing to the resource metadata", () =>
  withApp(async (app) => {
    const res = await mcp(app, undefined, "HEAD");
    assert.equal(res.status, 401);
    const header = res.headers.get("www-authenticate") ?? "";
    assert.ok(
      header.includes(`resource_metadata="${app.base.origin}/.well-known/oauth-protected-resource/mcp"`),
      header,
    );
  }));

test("discovery documents advertise registration, S256, the mcp scope and the /mcp resource", () =>
  withApp(async (app) => {
    const as = (await (await fetch(new URL("/.well-known/oauth-authorization-server", app.base))).json()) as Record<string, unknown>;
    assert.equal(as.registration_endpoint, `${app.base.origin}/register`);
    assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
    assert.deepEqual(as.scopes_supported, ["mcp"]);
    const prm = (await (await fetch(new URL("/.well-known/oauth-protected-resource/mcp", app.base))).json()) as Record<string, unknown>;
    assert.equal(prm.resource, `${app.base.origin}/mcp`);
  }));

test("registration rejects a redirect outside Google's allowlist and public clients", () =>
  withApp(async (app) => {
    const evil = await registerClient(app.base, ["https://evil.example/cb"]);
    assert.equal(evil.status, 400);
    assert.equal(((await evil.json()) as { error: string }).error, "invalid_client_metadata");

    const lookalike = await registerClient(app.base, ["https://oauth-redirect.googleusercontent.com.evil.example/r/x"]);
    assert.equal(lookalike.status, 400);

    const pub = await fetch(new URL("/register", app.base), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [GEMINI_REDIRECT], token_endpoint_auth_method: "none" }),
    });
    assert.equal(pub.status, 400);
  }));

test("full flow → tokens that open /mcp, with the expected token response", () =>
  withApp(async (app) => {
    const client = await registerGemini(app.base);
    const approved = await authorizeAndApprove(app.base, client, app.readCode);
    assert.equal(approved.state, "state-123");
    const res = await exchangeCode(app.base, client, approved);
    assert.equal(res.status, 200);
    const tokens = (await res.json()) as Tokens;
    assert.equal(tokens.token_type, "Bearer");
    assert.equal(tokens.expires_in, 3600);
    assert.equal(tokens.scope, "mcp");

    const ok = await mcp(app, tokens.access_token);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, clientId: client.clientId });
  }));

test("refresh returns the same refresh token and a new access token; the old one still works", () =>
  withApp(async (app) => {
    const s = await connectWithOAuth(app.base, app.readCode);
    const res = await tokenRequest(app.base, s, { grant_type: "refresh_token", refresh_token: s.refreshToken });
    assert.equal(res.status, 200);
    const next = (await res.json()) as Tokens;
    assert.equal(next.refresh_token, s.refreshToken);
    assert.notEqual(next.access_token, s.accessToken);
    assert.equal((await mcp(app, next.access_token)).status, 200);
    assert.equal((await mcp(app, s.accessToken)).status, 200);
  }));

test("redeeming a code twice → invalid_grant, and the first code's tokens are revoked", () =>
  withApp(async (app) => {
    const client = await registerGemini(app.base);
    const approved = await authorizeAndApprove(app.base, client, app.readCode);
    const first = (await (await exchangeCode(app.base, client, approved)).json()) as Tokens;
    const second = await exchangeCode(app.base, client, approved);
    assert.equal(second.status, 400);
    assert.equal(((await second.json()) as { error: string }).error, "invalid_grant");
    assert.equal((await mcp(app, first.access_token)).status, 401);
    const refresh = await tokenRequest(app.base, client, { grant_type: "refresh_token", refresh_token: first.refresh_token });
    assert.equal(refresh.status, 400);
  }));

test("a wrong code_verifier → invalid_grant", () =>
  withApp(async (app) => {
    const client = await registerGemini(app.base);
    const approved = await authorizeAndApprove(app.base, client, app.readCode);
    const res = await exchangeCode(app.base, client, { ...approved, verifier: crypto.randomBytes(32).toString("base64url") });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: string }).error, "invalid_grant");
  }));

test("an authorization code older than 5 minutes → invalid_grant", () =>
  withApp(async (app) => {
    const client = await registerGemini(app.base);
    const approved = await authorizeAndApprove(app.base, client, app.readCode);
    app.advance(5 * 60_000 + 1);
    const res = await exchangeCode(app.base, client, approved);
    assert.equal(res.status, 400);
  }));

test("an access token after 3601 seconds → 401; a refresh after 30 idle days → invalid_grant", () =>
  withApp(async (app) => {
    const s = await connectWithOAuth(app.base, app.readCode);
    app.advance(3601 * 1000);
    assert.equal((await mcp(app, s.accessToken)).status, 401);
    app.advance(30 * 24 * 3600 * 1000);
    const res = await tokenRequest(app.base, s, { grant_type: "refresh_token", refresh_token: s.refreshToken });
    assert.equal(res.status, 400);
  }));

test("restart: a new provider on the same state file accepts the old access and refresh tokens", async () => {
  const first = await startTestApp();
  let s: Awaited<ReturnType<typeof connectWithOAuth>>;
  try {
    s = await connectWithOAuth(first.base, first.readCode);
  } finally {
    await first.close();
  }
  // Same port, so the same issuer origin, as with an ngrok static domain.
  await withApp(
    async (second) => {
      assert.equal((await mcp(second, s.accessToken)).status, 200);
      const res = await tokenRequest(second.base, s, { grant_type: "refresh_token", refresh_token: s.refreshToken });
      assert.equal(res.status, 200);
    },
    { statePath: first.statePath, port: Number(first.base.port) },
  );
});

test("the 21st registered client drops the oldest", () =>
  withApp(async (app) => {
    const store = app.provider.clientsStore;
    const register = store.registerClient!.bind(store);
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) {
      const id = `client-${i}`;
      ids.push(id);
      await register({
        client_id: id,
        client_secret: "s",
        client_id_issued_at: i,
        redirect_uris: [GEMINI_REDIRECT],
        token_endpoint_auth_method: "client_secret_post",
      } as Parameters<typeof register>[0]);
    }
    assert.equal(await store.getClient(ids[0]!), undefined);
    assert.ok(await store.getClient(ids[20]!));
    const page = await fetch(authorizeUrl(app.base, ids[0]!, "x".repeat(43)));
    assert.equal(page.status, 400);
  }));

test("approval page: a code input, a wrong code counts down, the right code redirects with state", () =>
  withApp(async (app) => {
    const client = await registerGemini(app.base);
    const page = await fetch(authorizeUrl(app.base, client.clientId, "x".repeat(43)));
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /name="code"/);
    // A stranger can send a crafted /authorize link; the code must only go on
    // a page that the person's own Gemini opened.
    assert.match(html, /Approve only if this page opened right after you clicked Next in Gemini\./);
    assert.match(html, /Approve Gemini's access|Approve Gemini&#39;s access/);
    const requestId = requestIdFrom(html);

    const code = await app.readCode();
    const wrongCode = code === "00000000" ? "11111111" : "00000000";
    const wrong = await submitCode(app.base, requestId, wrongCode);
    assert.equal(wrong.status, 200);
    assert.match(await wrong.text(), /You have 4 attempts left\./);

    const right = await submitCode(app.base, requestId, code);
    assert.equal(right.status, 302);
    const location = new URL(right.headers.get("location")!);
    assert.equal(`${location.origin}${location.pathname}`, GEMINI_REDIRECT);
    assert.ok(location.searchParams.get("code"));
    assert.equal(location.searchParams.get("state"), "state-123");
  }));

test("the state file holds no raw token", () =>
  withApp(async (app) => {
    const s = await connectWithOAuth(app.base, app.readCode);
    const text = fs.readFileSync(app.statePath, "utf8");
    assert.equal(text.includes(s.accessToken), false);
    assert.equal(text.includes(s.refreshToken), false);
  }));

test("revoking the refresh token cuts off its access token and further refreshes", () =>
  withApp(async (app) => {
    const s = await connectWithOAuth(app.base, app.readCode);
    const res = await fetch(new URL("/revoke", app.base), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: s.clientId, client_secret: s.clientSecret, token: s.refreshToken }).toString(),
    });
    assert.equal(res.status, 200);
    assert.equal((await mcp(app, s.accessToken)).status, 401);
    const refresh = await tokenRequest(app.base, s, { grant_type: "refresh_token", refresh_token: s.refreshToken });
    assert.equal(refresh.status, 400);
    assert.equal(((await refresh.json()) as { error: string }).error, "invalid_grant");
  }));

test("the request log has no query string, approval code or token", () =>
  withApp(async (app) => {
    const s = await connectWithOAuth(app.base, app.readCode);
    await mcp(app, s.accessToken);
    assert.ok(app.logs.length >= 5, `expected request lines, got ${app.logs.length}`);
    const all = app.logs.join("\n");
    assert.equal(all.includes("?"), false);
    assert.equal(all.includes(s.accessToken), false);
    assert.equal(all.includes(s.refreshToken), false);
    for (const n of app.notices) if (n.kind === "code") assert.equal(all.includes(n.code), false);
  }));

test("deleting the state file while running → the old access token gets 401 and refresh gets invalid_grant", () =>
  withApp(async (app) => {
    const s = await connectWithOAuth(app.base, app.readCode);
    fs.rmSync(app.statePath);
    assert.equal((await mcp(app, s.accessToken)).status, 401);
    const res = await tokenRequest(app.base, s, { grant_type: "refresh_token", refresh_token: s.refreshToken });
    assert.equal(res.status, 400);
  }));

test("a flood of new registrations does not evict a client that holds grants", () =>
  withApp(async (app) => {
    const s = await connectWithOAuth(app.base, app.readCode);
    const store = app.provider.clientsStore;
    for (let i = 0; i < 25; i++) {
      await store.registerClient!({
        client_id: `flood-${i}`,
        client_secret: "x",
        redirect_uris: [GEMINI_REDIRECT],
        token_endpoint_auth_method: "client_secret_post",
      } as Parameters<NonNullable<typeof store.registerClient>>[0]);
    }
    assert.ok(await store.getClient(s.clientId));
    const res = await tokenRequest(app.base, s, { grant_type: "refresh_token", refresh_token: s.refreshToken });
    assert.equal(res.status, 200);
  }));

test("when every client slot holds a grant in use, a new registration is refused", () =>
  withApp(async (app) => {
    for (let i = 0; i < 20; i++) {
      const s = await connectWithOAuth(app.base, app.readCode);
      assert.equal((await mcp(app, s.accessToken)).status, 200);
    }
    const store = app.provider.clientsStore;
    await assert.rejects(
      async () =>
        store.registerClient!({
          client_id: "one-too-many",
          client_secret: "x",
          redirect_uris: [GEMINI_REDIRECT],
          token_endpoint_auth_method: "client_secret_post",
        } as Parameters<NonNullable<typeof store.registerClient>>[0]),
      (err: Error) => err.message.includes("state file"),
    );
  }));

test("a malformed request gets an error without a stack trace or local path", () =>
  withApp(async (app) => {
    const res = await fetch(new URL("/register", app.base), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad",
    });
    assert.equal(res.status, 400);
    const text = await res.text();
    assert.equal(text.includes("node_modules"), false, text);
    assert.equal(text.includes(process.cwd()), false, text);
    assert.equal(text.includes("    at "), false, text);
  }));

test("a 401 on /mcp logs why, without the token", () =>
  withApp(async (app) => {
    await mcp(app);
    await mcp(app, "not-a-real-token");
    const lines = app.logs.filter((l) => l.startsWith("POST /mcp 401"));
    assert.equal(lines.length, 2, app.logs.join("\n"));
    assert.match(lines[0]!, /Missing Authorization header/);
    assert.match(lines[1]!, /Unknown access token/);
    assert.equal(lines[1]!.includes("not-a-real-token"), false);
  }));

const newClient = (id: string) =>
  ({
    client_id: id,
    client_secret: "x",
    redirect_uris: [GEMINI_REDIRECT],
    token_endpoint_auth_method: "client_secret_post",
  }) as Parameters<NonNullable<TestApp["provider"]["clientsStore"]["registerClient"]>>[0];

test("a new registration replaces the oldest approved client whose token never reached /mcp (issue #15)", () =>
  withApp(async (app) => {
    const used = await connectWithOAuth(app.base, app.readCode);
    assert.equal((await mcp(app, used.accessToken)).status, 200);
    const unused: Awaited<ReturnType<typeof connectWithOAuth>>[] = [];
    for (let i = 0; i < 19; i++) unused.push(await connectWithOAuth(app.base, app.readCode));
    const store = app.provider.clientsStore;

    // Within an hour of approval, Gemini may still be on its way to /mcp.
    await assert.rejects(async () => store.registerClient!(newClient("too-soon")), (err: Error) => err.message.includes("state file"));
    assert.equal(app.notices.at(-1)?.kind, "clients_full", "the terminal says why");

    app.advance(61 * 60_000);
    await store.registerClient!(newClient("second-account"));
    assert.ok(await store.getClient("second-account"));
    assert.equal(await store.getClient(unused[0]!.clientId), undefined, "the oldest unused client is replaced");
    assert.ok(await store.getClient(unused[1]!.clientId));
    // Its tokens go with it.
    const refresh = await tokenRequest(app.base, unused[0]!, { grant_type: "refresh_token", refresh_token: unused[0]!.refreshToken });
    assert.equal(refresh.status, 400);
    assert.equal(((await refresh.json()) as { error: string }).error, "invalid_client");
    const saved = JSON.stringify(JSON.parse(fs.readFileSync(app.statePath, "utf8")));
    assert.ok(!saved.includes(unused[0]!.clientId), "no token of the replaced client is left in the state file");
    // The client in use is never replaced, and keeps working.
    assert.ok(await store.getClient(used.clientId));
    const again = await tokenRequest(app.base, used, { grant_type: "refresh_token", refresh_token: used.refreshToken });
    assert.equal(again.status, 200);
  }));

test("a client is replaced only after every grant it holds is idle for 30 days, when it was used", () =>
  withApp(async (app) => {
    const all: Awaited<ReturnType<typeof connectWithOAuth>>[] = [];
    for (let i = 0; i < 20; i++) {
      const s = await connectWithOAuth(app.base, app.readCode);
      assert.equal((await mcp(app, s.accessToken)).status, 200);
      all.push(s);
    }
    const store = app.provider.clientsStore;
    app.advance(29 * 24 * 3600_000);
    await assert.rejects(async () => store.registerClient!(newClient("early")), (err: Error) => err.message.includes("state file"));
    app.advance(2 * 24 * 3600_000);
    await store.registerClient!(newClient("after-30-days"));
    assert.equal(await store.getClient(all[0]!.clientId), undefined);
  }));

test("a flood of registrations replaces at most one abandoned client per free place it takes", () =>
  withApp(async (app) => {
    const approved: string[] = [];
    for (let i = 0; i < 20; i++) approved.push((await connectWithOAuth(app.base, app.readCode)).clientId);
    app.advance(2 * 3600_000);
    const store = app.provider.clientsStore;
    for (let i = 0; i < 25; i++) await store.registerClient!(newClient(`flood-${i}`));
    // The first registration takes one abandoned place; the rest replace each other.
    const left = (await Promise.all(approved.map((id) => store.getClient(id)))).filter(Boolean);
    assert.equal(left.length, 19);
  }));

test("restart: a grant marked as used on /mcp stays protected", async () => {
  const statePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sgg-used-")), "state.json");
  let first = "";
  let port = 0;
  await withApp(
    async (app) => {
      port = Number(app.base.port);
      const s = await connectWithOAuth(app.base, app.readCode);
      first = s.clientId;
      assert.equal((await mcp(app, s.accessToken)).status, 200);
    },
    { statePath },
  );
  await withApp(
    async (app) => {
      for (let i = 0; i < 19; i++) {
        const s = await connectWithOAuth(app.base, app.readCode);
        assert.equal((await mcp(app, s.accessToken)).status, 200);
      }
      app.advance(2 * 3600_000);
      const store = app.provider.clientsStore;
      await assert.rejects(async () => store.registerClient!(newClient("one-too-many")), (err: Error) => err.message.includes("state file"));
      assert.ok(await store.getClient(first));
    },
    { statePath, port },
  );
});
