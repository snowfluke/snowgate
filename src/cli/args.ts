import { parseArgs } from "node:util";
import type { TunnelChoice } from "../tunnel/tunnel.ts";

export type CliArgs =
  | { kind: "run"; folder: string; tunnel: TunnelChoice | "saved" }
  | { kind: "setup-cloudflare"; hostname: string }
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "update" };

export const USAGE = `Usage: snowgate <folder> [--domain <name>.ngrok-free.app | --cloudflare <hostname> | --random-url]
       snowgate setup-cloudflare <hostname>
       snowgate update
       snowgate --version

  <folder>           The folder that Gemini can read and edit. Gemini cannot see anything outside it.
  --domain           Your free ngrok static domain, so the URL stays the same after a restart.
                     Snowgate saves it, so the next starts need only the folder.
  --cloudflare       A hostname on your own Cloudflare domain, instead of ngrok. Snowgate saves it too.
  --random-url       Uses a new random ngrok URL for this start. The saved domain stays.
  setup-cloudflare   Connects a hostname on your Cloudflare domain to this computer. Do this one time.
  update             Replaces this program with the newest release from GitHub.`;

const URL_DECORATION = /^https?:\/\/|\/+$/g;
export const HOSTNAME = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

// People paste hostnames from a dashboard, often with https:// and a slash.
function cleanHost(value: string): string {
  return value.replace(URL_DECORATION, "");
}

function hostnameOrThrow(value: string | undefined, usage: string): string {
  if (value === undefined) throw new Error(`Tell me which hostname to use.\n\n${usage}`);
  const host = cleanHost(value);
  if (!HOSTNAME.test(host)) throw new Error(`"${value}" is not a hostname such as gemini.example.com.\n\n${usage}`);
  return host;
}

export function parseCliArgs(argv: string[]): CliArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        domain: { type: "string" },
        cloudflare: { type: "string" },
        "random-url": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (err) {
    throw new Error(`${(err as Error).message}\n\n${USAGE}`);
  }
  if (parsed.values.help) return { kind: "help" };
  if (parsed.values.version) return { kind: "version" };

  const [first, ...rest] = parsed.positionals;
  if (first === "setup-cloudflare") {
    if (rest.length > 1) throw new Error(`Give only one hostname.\n\n${USAGE}`);
    return { kind: "setup-cloudflare", hostname: hostnameOrThrow(rest[0], USAGE) };
  }

  // A folder named "update" can still be shared as ./update.
  if (first === "update") {
    if (rest.length > 0) throw new Error(`update takes no folder.\n\n${USAGE}`);
    return { kind: "update" };
  }

  if (first === undefined) throw new Error(`Tell me which folder to share.\n\n${USAGE}`);
  if (rest.length > 0) throw new Error(`Give only one folder.\n\n${USAGE}`);
  const { domain, cloudflare, "random-url": randomUrl } = parsed.values;
  if ([domain !== undefined, cloudflare !== undefined, randomUrl === true].filter(Boolean).length > 1) {
    throw new Error(`Use only one of --domain, --cloudflare and --random-url.\n\n${USAGE}`);
  }
  if (cloudflare !== undefined) {
    return { kind: "run", folder: first, tunnel: { kind: "cloudflare", hostname: hostnameOrThrow(cloudflare, USAGE) } };
  }
  // No tunnel flag: main.ts uses the saved tunnel, or a random ngrok URL.
  if (domain === undefined && !randomUrl) return { kind: "run", folder: first, tunnel: "saved" };
  // Checked like --cloudflare: a domain that passes is saved for the next start.
  const ngrokDomain = domain === undefined ? undefined : hostnameOrThrow(domain, USAGE);
  return { kind: "run", folder: first, tunnel: ngrokDomain ? { kind: "ngrok", domain: ngrokDomain } : { kind: "ngrok" } };
}
