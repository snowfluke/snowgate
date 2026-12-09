import { parseArgs } from "node:util";

export type CliArgs = { kind: "run"; folder: string; domain?: string } | { kind: "help" };

export const USAGE = `Usage: supergateway-gemini <folder> [--domain <name>.ngrok-free.app]

  <folder>   The folder that Gemini can read and edit. Gemini cannot see anything outside it.
  --domain   Your free ngrok static domain, so the URL stays the same after a restart.`;

const URL_DECORATION = /^https?:\/\/|\/+$/g;

export function parseCliArgs(argv: string[]): CliArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { domain: { type: "string" }, help: { type: "boolean", short: "h" } },
    });
  } catch (err) {
    throw new Error(`${(err as Error).message}\n\n${USAGE}`);
  }
  if (parsed.values.help) return { kind: "help" };
  if (parsed.positionals.length !== 1) {
    throw new Error(`${parsed.positionals.length === 0 ? "Tell me which folder to share." : "Give only one folder."}\n\n${USAGE}`);
  }
  const folder = parsed.positionals[0]!;
  // People paste the domain from the ngrok dashboard, often with https://.
  const domain = parsed.values.domain?.replace(URL_DECORATION, "");
  return domain ? { kind: "run", folder, domain } : { kind: "run", folder };
}
