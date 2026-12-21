import { parseArgs } from "node:util";
import type { TunnelChoice } from "../tunnel/tunnel.ts";

// The port of the usual start; the OAuth server and the tunnel both use it.
export const DEFAULT_PORT = 8000;
// The port of --aistudio. Not 8000, so the Gemini app's Snowgate can run at
// the same time. The extension's manifest names this port.
export const AISTUDIO_PORT = 8001;

export type CliArgs =
  | { kind: "run"; folder: string; tunnel: TunnelChoice | "saved" }
  // One more Snowgate next to the usual one, for another project (issue #20).
  // Only ngrok: every Snowgate shares the one Cloudflare tunnel, which would
  // send this project's requests to the other Snowgate too.
  | { kind: "run_on_port"; folder: string; port: number; tunnel: Extract<TunnelChoice, { kind: "ngrok" }> }
  | { kind: "aistudio"; folder: string }
  | { kind: "speak"; text: string; out: string; voice: string | undefined; style: string | undefined }
  | { kind: "setup-cloudflare"; hostname: string }
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "update" };

export const USAGE = `Usage: snowgate <folder> [--domain <name>.ngrok-free.app | --cloudflare <hostname> | --random-url]
       snowgate <folder> --port <number> [--domain <name>.ngrok-free.app]
       snowgate <folder> --aistudio
       snowgate speak "<text>" --out <file>.wav [--voice <name>] [--style "<how to say it>"]
       snowgate setup-cloudflare <hostname>
       snowgate update
       snowgate --version

  <folder>           The folder that Gemini can read and edit. Gemini cannot see anything outside it.
  --domain           Your free ngrok static domain, so the URL stays the same after a restart.
                     Snowgate saves it, so the next starts need only the folder.
  --cloudflare       A hostname on your own Cloudflare domain, instead of ngrok. Snowgate saves it too.
  --random-url       Uses a new random ngrok URL for this start. The saved domain stays.
  --port             Runs one more Snowgate for another folder, on this port instead of 8000. It uses ngrok,
                     and does not use or change the saved domain. A free ngrok account allows one ngrok at a time,
                     so start the usual Snowgate with --cloudflare.
  --aistudio         Serves the Snowgate browser extension in Google AI Studio, on this computer only, without a tunnel.
  speak              Makes a speech file with Google AI Studio's speech page. It needs snowgate <folder> --aistudio
                     running and the browser extension. You click Run in AI Studio; the file is saved in that folder.
  setup-cloudflare   Connects a hostname on your Cloudflare domain to this computer. Do this one time.
  update             Replaces this program with the newest release from GitHub.`;

const URL_DECORATION = /^https?:\/\/|\/+$/g;
const DIGITS = /^\d+$/;
export const HOSTNAME = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

// People paste hostnames from a dashboard, often with https:// and a slash.
function cleanHost(value: string): string {
  return value.replace(URL_DECORATION, "");
}

function portOrThrow(value: string): number {
  const port = Number(value);
  if (!DIGITS.test(value) || port < 1024 || port > 65535) throw new Error(`"${value}" is not a port. Give a number from 1024 to 65535.\n\n${USAGE}`);
  if (port === AISTUDIO_PORT) throw new Error(`Port ${AISTUDIO_PORT} is for --aistudio. Give another port.\n\n${USAGE}`);
  return port;
}

function hostnameOrThrow(value: string | undefined, usage: string): string {
  if (value === undefined) throw new Error(`Tell me which hostname to use.\n\n${usage}`);
  const host = cleanHost(value);
  if (!HOSTNAME.test(host)) throw new Error(`"${value}" is not a hostname such as gemini.example.com.\n\n${usage}`);
  return host;
}

// speak has its own options, so they are not accepted by a normal start.
function parseSpeakArgs(argv: string[]): CliArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { out: { type: "string" }, voice: { type: "string" }, style: { type: "string" }, help: { type: "boolean", short: "h" } },
    });
  } catch (err) {
    throw new Error(`${(err as Error).message}\n\n${USAGE}`);
  }
  if (parsed.values.help) return { kind: "help" };
  const [text, ...rest] = parsed.positionals;
  if (text === undefined || text.trim() === "") throw new Error(`Tell me what to say.\n\n${USAGE}`);
  if (rest.length > 0) throw new Error(`Put the whole text in one pair of quotes.\n\n${USAGE}`);
  const { out, voice, style } = parsed.values;
  if (out === undefined) throw new Error(`Tell me where to save the clip, with --out <file>.wav.\n\n${USAGE}`);
  return { kind: "speak", text, out, voice, style };
}

export function parseCliArgs(argv: string[]): CliArgs {
  // A folder named "speak" can still be shared as ./speak.
  if (argv[0] === "speak") return parseSpeakArgs(argv.slice(1));
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        domain: { type: "string" },
        cloudflare: { type: "string" },
        "random-url": { type: "boolean" },
        aistudio: { type: "boolean" },
        port: { type: "string" },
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
  const { domain, cloudflare, "random-url": randomUrl, aistudio } = parsed.values;
  if (aistudio && parsed.values.port !== undefined) throw new Error(`--aistudio always uses port ${AISTUDIO_PORT}, so leave out --port.\n\n${USAGE}`);
  if (aistudio) {
    if (domain !== undefined || cloudflare !== undefined || randomUrl) throw new Error(`--aistudio needs no tunnel, so leave out --domain, --cloudflare and --random-url.\n\n${USAGE}`);
    return { kind: "aistudio", folder: first };
  }
  if ([domain !== undefined, cloudflare !== undefined, randomUrl === true].filter(Boolean).length > 1) {
    throw new Error(`Use only one of --domain, --cloudflare and --random-url.\n\n${USAGE}`);
  }
  const port = parsed.values.port === undefined ? DEFAULT_PORT : portOrThrow(parsed.values.port);
  if (port !== DEFAULT_PORT) {
    if (cloudflare !== undefined) {
      throw new Error(
        `Cloudflare runs only on port ${DEFAULT_PORT}, because every Snowgate uses the same Cloudflare tunnel. Start the Snowgate with --cloudflare without --port, and give this one --domain or no tunnel flag.\n\n${USAGE}`,
      );
    }
    const ngrokDomain = domain === undefined ? undefined : hostnameOrThrow(domain, USAGE);
    return { kind: "run_on_port", folder: first, port, tunnel: ngrokDomain ? { kind: "ngrok", domain: ngrokDomain } : { kind: "ngrok" } };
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
