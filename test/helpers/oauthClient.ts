// A scripted OAuth client that sends the same requests the Gemini web app sent
// to the logging probe on 2026-12-09 (see the design doc, "Constraints").
import crypto from "node:crypto";

const GEMINI_ID = "user_bound_custom-mcp-30dfe8ed644e8e869b8c1749";
export const GEMINI_REDIRECT = `https://oauth-redirect.googleusercontent.com/r/${GEMINI_ID}`;
const GEMINI_REDIRECTS = ["-sandbox", "-test", ""].flatMap((env) =>
  ["r", "a"].map((kind) => `https://oauth-redirect${env}.googleusercontent.com/${kind}/${GEMINI_ID}`),
);

const REQUEST_ID_PATTERN = /name="request_id" value="([^"]+)"/;

export type RegisteredClient = { clientId: string; clientSecret: string };
export type ApprovedCode = { code: string; verifier: string; state: string | null };
export type Tokens = { access_token: string; refresh_token: string; token_type: string; expires_in: number; scope: string };

export async function registerClient(base: URL, redirectUris: string[] = GEMINI_REDIRECTS): Promise<Response> {
  return fetch(new URL("/register", base), {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "OpenAuth" },
    body: JSON.stringify({
      client_name: "Google",
      redirect_uris: redirectUris,
      response_types: ["code"],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "client_secret_post",
    }),
  });
}

export async function registerGemini(base: URL): Promise<RegisteredClient> {
  const res = await registerClient(base);
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { client_id: string; client_secret: string };
  return { clientId: body.client_id, clientSecret: body.client_secret };
}

export function authorizeUrl(base: URL, clientId: string, challenge: string): URL {
  const url = new URL("/authorize", base);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: GEMINI_REDIRECT,
    scope: "mcp",
    resource: new URL("/mcp", base).href,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-123",
  }).toString();
  return url;
}

export function requestIdFrom(html: string): string {
  const match = REQUEST_ID_PATTERN.exec(html);
  if (!match?.[1]) throw new Error(`no request_id in page: ${html.slice(0, 200)}`);
  return match[1];
}

export async function submitCode(base: URL, requestId: string, code: string): Promise<Response> {
  return fetch(new URL("/approve", base), {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ request_id: requestId, code }).toString(),
  });
}

export async function authorizeAndApprove(
  base: URL,
  client: RegisteredClient,
  readCode: () => Promise<string>,
): Promise<ApprovedCode> {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const page = await fetch(authorizeUrl(base, client.clientId, challenge));
  if (page.status !== 200) throw new Error(`authorize failed: ${page.status} ${await page.text()}`);
  const requestId = requestIdFrom(await page.text());
  const approved = await submitCode(base, requestId, await readCode());
  const location = approved.headers.get("location");
  if (approved.status !== 302 || !location) throw new Error(`approve failed: ${approved.status}`);
  const back = new URL(location);
  const code = back.searchParams.get("code");
  if (!code) throw new Error(`no code in redirect: ${location}`);
  return { code, verifier, state: back.searchParams.get("state") };
}

export async function tokenRequest(base: URL, client: RegisteredClient, fields: Record<string, string>): Promise<Response> {
  return fetch(new URL("/token", base), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...fields }).toString(),
  });
}

export async function exchangeCode(base: URL, client: RegisteredClient, approved: ApprovedCode): Promise<Response> {
  return tokenRequest(base, client, {
    grant_type: "authorization_code",
    code: approved.code,
    code_verifier: approved.verifier,
    redirect_uri: GEMINI_REDIRECT,
    resource: new URL("/mcp", base).href,
  });
}

export async function connectWithOAuth(
  base: URL,
  readCode: () => Promise<string>,
): Promise<{ accessToken: string; refreshToken: string } & RegisteredClient> {
  const client = await registerGemini(base);
  const approved = await authorizeAndApprove(base, client, readCode);
  const res = await exchangeCode(base, client, approved);
  if (res.status !== 200) throw new Error(`token failed: ${res.status} ${await res.text()}`);
  const tokens = (await res.json()) as Tokens;
  return { ...client, accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
}
