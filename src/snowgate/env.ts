// The environment a command gets (the user chose option B): a copy of
// Snowgate's own, without values that look like keys or tokens, so a
// command Gemini runs cannot print them. A command the person approved with
// a confirmation code gets everything, because they approved that exact text.

const SECRET_NAME = /TOKEN|SECRET|PASSW|API_?KEY|PRIVATE|CREDENTIAL|AUTH/i;
const SECRET_PREFIXES = ["NGROK_", "CLOUDFLARE_", "SNOWGATE_"];
// Git over SSH needs the agent socket; its name matches AUTH.
const KEEP = new Set(["SSH_AUTH_SOCK"]);

function isSecret(name: string): boolean {
  if (KEEP.has(name.toUpperCase())) return false;
  return SECRET_NAME.test(name) || SECRET_PREFIXES.some((p) => name.toUpperCase().startsWith(p));
}

export function commandEnv(env: NodeJS.ProcessEnv, opts: { confirmed: boolean }): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (!opts.confirmed && isSecret(name)) continue;
    out[name] = value;
  }
  // So scripts can tell they run under Snowgate.
  out.SNOWGATE = "1";
  return out;
}
