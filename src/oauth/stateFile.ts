// The OAuth grants that must survive a restart, so Gemini stays connected when
// the public URL stays the same (an ngrok static domain). One section per
// issuer origin: grants made for one URL are never valid on another.
//
// The file is also the person's off switch: deleting it, or editing it, while
// the server runs takes effect on the next request. So every read checks
// whether the file changed on disk since this process last read or wrote it.
import fs from "node:fs";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { writePrivateFile } from "../privateFile.ts";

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
  // When /mcp first accepted an access token from this grant; null until then.
  // An approved grant that never reached /mcp is one whose linking failed on
  // Gemini's side (issue #15), and its client slot may be given to a new one.
  usedOnMcpAt: number | null;
};

export type IssuerState = {
  // Client secrets are stored as issued: the SDK compares them as plain strings.
  clients: OAuthClientInformationFull[];
  accessTokens: StoredAccessToken[];
  refreshTokens: StoredRefreshToken[];
};

type FileShape = { version: 1; issuers: Record<string, IssuerState> };
// Identifies one version of the file on disk; "missing" when there is none.
type DiskVersion = string;

const EMPTY: IssuerState = { clients: [], accessTokens: [], refreshTokens: [] };

export class StateFile {
  readonly #path: string;
  readonly #issuer: string;
  #file: FileShape;
  #version: DiskVersion;

  private constructor(filePath: string, issuer: string, file: FileShape, version: DiskVersion) {
    this.#path = filePath;
    this.#issuer = issuer;
    this.#file = file;
    this.#version = version;
  }

  static load(filePath: string, issuer: string): StateFile {
    const { file, version } = readFile(filePath);
    return new StateFile(filePath, issuer, file, version);
  }

  get(): IssuerState {
    this.#refresh();
    return structuredClone(this.#file.issuers[this.#issuer] ?? EMPTY);
  }

  save(next: IssuerState): void {
    this.#refresh();
    this.#file = { ...this.#file, issuers: { ...this.#file.issuers, [this.#issuer]: next } };
    writePrivateFile(this.#path, JSON.stringify(this.#file, null, 2));
    this.#version = diskVersion(this.#path);
  }

  // A changed file that no longer parses throws here, so the request fails
  // instead of running on grants the person tried to remove.
  #refresh(): void {
    const current = diskVersion(this.#path);
    if (current === this.#version) return;
    const { file, version } = readFile(this.#path);
    this.#file = file;
    this.#version = version;
  }
}

function diskVersion(filePath: string): DiskVersion {
  const stat = fs.statSync(filePath, { throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : "missing";
}

function readFile(filePath: string): { file: FileShape; version: DiskVersion } {
  const version = diskVersion(filePath);
  if (version === "missing") return { file: { version: 1, issuers: {} }, version };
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
  const file = parsed as FileShape;
  // Files from 0.5.2 and earlier have no usedOnMcpAt. Counting those grants as
  // used means an update never makes a working Gemini connection replaceable.
  for (const section of Object.values(file.issuers)) {
    for (const t of section.refreshTokens) {
      if ((t as Partial<StoredRefreshToken>).usedOnMcpAt === undefined) t.usedOnMcpAt = t.lastUsedAt;
    }
  }
  return { file, version };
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
