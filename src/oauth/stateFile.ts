// The OAuth grants that must survive a restart, so Gemini stays connected when
// the public URL stays the same (an ngrok static domain). One section per
// issuer origin: grants made for one URL are never valid on another.
import fs from "node:fs";
import path from "node:path";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";

export type StoredAccessToken = {
  hash: string;
  clientId: string;
  scopes: string[];
  resource: string;
  expiresAt: number;
  refreshHash: string;
};

export type StoredRefreshToken = {
  hash: string;
  clientId: string;
  scopes: string[];
  resource: string;
  lastUsedAt: number;
};

export type IssuerState = {
  // Client secrets are stored as issued: the SDK compares them as plain strings.
  clients: OAuthClientInformationFull[];
  accessTokens: StoredAccessToken[];
  refreshTokens: StoredRefreshToken[];
};

type FileShape = { version: 1; issuers: Record<string, IssuerState> };

const EMPTY: IssuerState = { clients: [], accessTokens: [], refreshTokens: [] };

export class StateFile {
  readonly #path: string;
  readonly #issuer: string;
  #file: FileShape;

  private constructor(filePath: string, issuer: string, file: FileShape) {
    this.#path = filePath;
    this.#issuer = issuer;
    this.#file = file;
  }

  static load(filePath: string, issuer: string): StateFile {
    if (!fs.existsSync(filePath)) return new StateFile(filePath, issuer, { version: 1, issuers: {} });
    const text = fs.readFileSync(filePath, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`The state file ${filePath} is not valid JSON (${(err as Error).message}). Delete it to start fresh; Gemini will then ask you to approve again.`);
    }
    const problem = shapeProblem(parsed);
    if (problem) {
      throw new Error(`The state file ${filePath} has an unexpected shape (${problem}). Delete it to start fresh; Gemini will then ask you to approve again.`);
    }
    return new StateFile(filePath, issuer, parsed as FileShape);
  }

  get(): IssuerState {
    return structuredClone(this.#file.issuers[this.#issuer] ?? EMPTY);
  }

  save(next: IssuerState): void {
    this.#file = { ...this.#file, issuers: { ...this.#file.issuers, [this.#issuer]: next } };
    const dir = path.dirname(this.#path);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${this.#path}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.#file, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.#path);
  }
}

function shapeProblem(value: unknown): string | undefined {
  if (!isObject(value) || value.version !== 1 || !isObject(value.issuers)) return "expected { version: 1, issuers: {...} }";
  for (const [issuer, section] of Object.entries(value.issuers)) {
    if (!isObject(section)) return `issuer ${issuer} is not an object`;
    for (const key of ["clients", "accessTokens", "refreshTokens"] as const) {
      const list = section[key];
      if (!Array.isArray(list)) return `issuer ${issuer}: ${key} is not a list`;
      if (!list.every(isObject)) return `issuer ${issuer}: ${key} has an entry that is not an object`;
    }
    const tokens = [...(section.accessTokens as object[]), ...(section.refreshTokens as object[])];
    if (!tokens.every((t) => typeof (t as { hash?: unknown }).hash === "string")) return `issuer ${issuer}: a token has no hash`;
    if (!(section.clients as object[]).every((c) => typeof (c as { client_id?: unknown }).client_id === "string")) {
      return `issuer ${issuer}: a client has no client_id`;
    }
  }
  return undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
