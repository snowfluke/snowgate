// The environment a command gets (the user chose option B): a copy of
// Snowgate's own, without values that look like keys or tokens, so a
// command Gemini runs cannot print them. A command the person approved with
// Gemini's approval card gets everything, because they approved that exact text.

// AUTH, but not AUTHOR: GIT_AUTHOR_NAME and GIT_AUTHOR_EMAIL set who commits.
const SECRET_NAME = /TOKEN|SECRET|PASSW|API_?KEY|PRIVATE|CREDENTIAL|AUTH(?!OR)/i;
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

// Read-only commands run with no Gemini card, but git reads the repository's
// own settings, and a folder that looks like a bare repository can bring its
// own. These two settings, given on git's command level through the
// environment, override the repository's: no fsmonitor program, and no bare
// repository unless named explicitly. ponytail: diff textconv and clean
// filters still come from the repository; the file tools and the guard keep
// .git itself from being changed without the person's code.
const SAFE_GIT: ReadonlyArray<readonly [string, string]> = [
  ["core.fsmonitor", "false"],
  ["safe.bareRepository", "explicit"],
];

export function withSafeGit(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  let count = Number(out.GIT_CONFIG_COUNT ?? 0) || 0;
  for (const [key, value] of SAFE_GIT) {
    out[`GIT_CONFIG_KEY_${count}`] = key;
    out[`GIT_CONFIG_VALUE_${count}`] = value;
    count++;
  }
  out.GIT_CONFIG_COUNT = String(count);
  return out;
}
