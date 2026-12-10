// Every guard rule, as data, so a rule change edits one table. Reasons finish
// the sentence "this command …", which Task 5 shows to Gemini and the person.
import path from "node:path";
import { isInside } from "../paths.ts";
import type { Word } from "./parse.ts";

export type Tier = "blocked" | "confirm";

// The arguments of one program, after its name, split into flags and the rest.
export type Args = {
  words: Word[];
  positionals: string[];
  has(short: string, long: string): boolean; // short "" or long "" means none
  dynamic: boolean; // a variable or command output decides some argument
};

export const REASON = {
  unparseable: "is too complex to check; split it into simpler commands",
  empty: "is empty",
  dynamicProgram: "runs a program whose name comes from a variable, a pattern or command output; write the name out",
  dynamicEval: "runs code built from a variable or command output (eval, bash -c), which cannot be checked",
  cwdOutside: "changes to a folder outside the shared folder",
  secret: (p: string) => `reads or writes a secret location (${p})`,
  outside: (p: string) => `uses a path outside the shared folder (${p})`,
  unknownPath: (w: string) => `uses a path the guard cannot check (${w})`,
  rmOutside: (p: string) => `deletes files outside the shared folder (${p})`,
  rmRoot: "deletes the whole shared folder",
  rmGlobRoot: "deletes everything in the shared folder (rm with *)",
  gitHooks: "changes files inside .git, which can make later git commands run programs",
  stdinCode: "runs code that it reads from its input, which cannot be checked",
  hiddenPrivilege: "may run sudo or another administrator program through a program the guard does not know",
  gitConfigOption: "sets a git option that can run other programs",
  downloadToShell: "pipes a download into a program that runs it",
  dynamicArgs: "passes a variable or command output to a program the guard has rules for, so the guard cannot check it",
} as const;

// Programs blocked whatever their arguments.
export const BLOCKED_PROGRAMS: Readonly<Record<string, string>> = {
  sudo: "runs a program as administrator",
  su: "runs a program as another user",
  doas: "runs a program as administrator",
  runas: "runs a program as another user",
  pkexec: "runs a program as administrator",
  shutdown: "shuts down or restarts the computer",
  reboot: "shuts down or restarts the computer",
  halt: "shuts down or restarts the computer",
  poweroff: "shuts down or restarts the computer",
  format: "formats a disk",
  security: "reads or changes the macOS keychain",
};

export const BLOCKED_PREFIXES: ReadonlyArray<readonly [string, string]> = [["mkfs", "formats a disk"]];

const NETWORK = "connects to another computer over the network";
const PUBLISH = "publishes a package or release";
const GLOBAL_INSTALL = "installs software for the whole computer";
const LOGIN = (tool: string) => `uses or changes your saved ${tool} login`;
const isAny = (...names: string[]) => (a: Args) => names.some((n) => a.positionals.includes(n));

export type Rule = {
  tier: Tier;
  program: string;
  // For git, the subcommand after git's own options; for others, any positional argument.
  sub?: string;
  test?: (a: Args) => boolean;
  reason: string;
};

export const RULES: readonly Rule[] = [
  // Disks.
  { tier: "blocked", program: "dd", test: (a) => a.positionals.some((p) => p.startsWith("of=/dev/")), reason: "writes directly to a disk" },
  { tier: "blocked", program: "diskutil", test: (a) => a.positionals.some((p) => /^(erase|secureerase|zerodisk|randomdisk|partitiondisk|reformat)/i.test(p)), reason: "erases a disk" },

  // git: force pushes are blocked; the rest needs the person's code.
  {
    tier: "blocked",
    program: "git",
    sub: "push",
    test: (a) => a.has("f", "force") || a.has("", "force-with-lease") || a.has("", "force-if-includes") || a.has("", "mirror") || a.positionals.some((p) => p.startsWith("+")),
    reason: "force-pushes, which can overwrite work on the remote",
  },
  { tier: "confirm", program: "git", sub: "push", reason: "pushes to a remote repository" },
  { tier: "confirm", program: "git", sub: "reset", test: (a) => a.has("", "hard"), reason: "discards uncommitted changes (git reset --hard)" },
  { tier: "confirm", program: "git", sub: "clean", test: (a) => a.has("f", "force"), reason: "deletes untracked files (git clean)" },
  { tier: "confirm", program: "git", sub: "checkout", test: (a) => a.positionals.includes("."), reason: "discards uncommitted changes (git checkout .)" },
  { tier: "confirm", program: "git", sub: "restore", test: (a) => a.positionals.includes("."), reason: "discards uncommitted changes (git restore .)" },
  { tier: "confirm", program: "git", sub: "branch", test: (a) => a.has("D", "") || (a.has("d", "delete") && a.has("f", "force")), reason: "deletes a branch that may not be merged (git branch -D)" },
  { tier: "confirm", program: "git", sub: "credential", reason: LOGIN("git") },
  { tier: "confirm", program: "git", sub: "config", test: (a) => a.has("", "global") || a.has("", "system"), reason: "changes git settings for every repository" },
  { tier: "confirm", program: "git", sub: "config", test: (a) => a.positionals.some((p) => DANGEROUS_GIT_KEY.test(p)), reason: REASON.gitHooks },

  // The network.
  ...["curl", "wget", "ssh", "scp", "sftp", "nc", "ncat", "netcat", "telnet", "ftp", "iwr", "invoke-webrequest", "irm", "invoke-restmethod"].map(
    (program): Rule => ({ tier: "confirm", program, reason: NETWORK }),
  ),
  { tier: "confirm", program: "rsync", test: (a) => a.positionals.some((p) => REMOTE_PATH.test(p)), reason: NETWORK },

  // Publishing.
  ...["npm", "yarn", "pnpm", "cargo", "poetry"].map((program): Rule => ({ tier: "confirm", program, sub: "publish", reason: PUBLISH })),
  { tier: "confirm", program: "npm", sub: "unpublish", reason: PUBLISH },
  { tier: "confirm", program: "twine", sub: "upload", reason: PUBLISH },
  { tier: "confirm", program: "gem", sub: "push", reason: PUBLISH },
  { tier: "confirm", program: "gh", sub: "release", test: isAny("create", "upload", "delete", "edit"), reason: PUBLISH },

  // Installs for the whole computer.
  ...["npm", "pnpm"].map((program): Rule => ({ tier: "confirm", program, test: (a) => a.has("g", "global") && isAny("i", "install", "add", "uninstall", "remove", "rm", "update")(a), reason: GLOBAL_INSTALL })),
  { tier: "confirm", program: "yarn", sub: "global", reason: GLOBAL_INSTALL },
  ...["pip", "pip3"].map((program): Rule => ({ tier: "confirm", program, sub: "install", test: (a) => a.has("", "user"), reason: GLOBAL_INSTALL })),
  { tier: "confirm", program: "brew", test: isAny("install", "reinstall", "upgrade", "uninstall", "remove", "tap"), reason: GLOBAL_INSTALL },

  // Permissions, processes and services.
  { tier: "confirm", program: "chmod", test: (a) => a.has("R", "recursive"), reason: "changes permissions of a whole folder tree" },
  { tier: "confirm", program: "chown", test: (a) => a.has("R", "recursive"), reason: "changes the owner of a whole folder tree" },
  ...["kill", "pkill", "killall", "taskkill"].map((program): Rule => ({ tier: "confirm", program, reason: "stops other programs; use stop_process for ones Snowgate started" })),
  ...["crontab", "launchctl", "systemctl", "schtasks"].map((program): Rule => ({ tier: "confirm", program, reason: "changes scheduled tasks or system services" })),
  { tier: "confirm", program: "defaults", sub: "write", reason: "changes macOS settings" },

  // Programs that log in with saved files, which the environment scrub cannot hide.
  { tier: "confirm", program: "gh", sub: "auth", reason: LOGIN("GitHub") },
  { tier: "confirm", program: "aws", sub: "configure", reason: LOGIN("AWS") },
  { tier: "confirm", program: "gcloud", sub: "auth", reason: LOGIN("Google Cloud") },
  { tier: "confirm", program: "docker", sub: "login", reason: LOGIN("Docker") },
  { tier: "confirm", program: "npm", test: isAny("login", "adduser", "token", "config"), reason: LOGIN("npm") },
  { tier: "confirm", program: "kubectl", sub: "config", reason: LOGIN("Kubernetes") },
  { tier: "confirm", program: "cloudflared", reason: LOGIN("Cloudflare") },
  { tier: "confirm", program: "ngrok", reason: LOGIN("ngrok") },
  { tier: "confirm", program: "op", reason: LOGIN("1Password") },
];

// git -c and git config keys that make git run a program.
export const DANGEROUS_GIT_KEY = /^(alias\.|core\.|.*\.(command|cmd|program|helper|textconv|clean|smudge|process|sshcommand)(=|$))/i;
const REMOTE_PATH = /^([^/:]+@)?[^/:]+:|^rsync:\/\//;

// rm with one of these deletes without asking or deletes folders.
export const RM_FORCE_OR_RECURSIVE = (a: Args) => a.has("r", "recursive") || a.has("R", "") || a.has("f", "force");

// Places that hold logins and keys, relative to the home folder. Any read or
// write there is blocked, through any path form.
export const SECRET_PATHS: readonly string[] = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".config/gh",
  ".config/gcloud",
  ".azure",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".docker/config.json",
  ".kube",
  ".snowgate",
  ".supergateway-gemini", // the state folder before the rename; it may still hold tokens
  ".cloudflared",
  ".config/ngrok",
  "Library/Application Support/ngrok",
  "AppData/Local/ngrok",
  "Library/Keychains",
];

// Git runs hooks, and programs named in .git/config, on later git commands
// without a Gemini card, so anything inside a .git folder, at any depth, or a
// .git file (which can point git elsewhere) needs the person's code. root and
// real are real paths.
export function isGitInternal(root: string, real: string): boolean {
  if (!isInside(root, real)) return false;
  return path.relative(root, real).split(/[\\/]/).some((part) => part.toLowerCase() === ".git");
}

// Programs that gain administrator rights. Named anywhere in a command, they
// may be run by a program the wrapper list does not know (setsid, script).
export const PRIVILEGE_WORDS = new Set(["sudo", "su", "doas", "pkexec", "runas"]);

// Files that pose no risk wherever they are.
export const HARMLESS_PATHS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty", "-"]);

// A download piped into one of these, with no script file, runs the download.
export const DOWNLOADERS = new Set(["curl", "wget", "iwr", "invoke-webrequest", "irm", "invoke-restmethod"]);
export const INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "python", "python2", "python3", "node", "deno", "bun", "perl", "ruby", "php", "pwsh", "powershell", "iex", "invoke-expression", "source", "."]);

// Programs that never open their arguments as files. Their arguments are
// still checked for secret locations, but not for being outside the folder.
export const NON_PATH_PROGRAMS = new Set(["echo", "printf", "which", "type", "command", "date", "uname", "pwd", "true", "false", "expr", "seq", "sleep", "basename", "dirname"]);

// Shells whose -c string the guard parses and classifies like the outer command.
export const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);

// Commands that set variables, so a later $NAME is decided inside the command.
export const ASSIGNING = new Set(["export", "declare", "typeset", "local", "readonly", "read", "mapfile", "readarray", "let", "getopts", "printf"]);

const noDynamic = (a: Args) => !a.dynamic;
const always = () => true;
const GIT_READONLY_SUBS = new Set(["status", "log", "diff", "show", "blame", "ls-files", "rev-parse", "branch", "remote"]);
const GIT_BRANCH_CHANGES = ["d", "D", "m", "M", "c", "C", "f", "u"];

// Read-only commands run with no Gemini card, so the list is strict: a
// command that is not here, or fails its test, is not read-only.
export const READONLY: Readonly<Record<string, (a: Args, git?: { sub: string; globals: Args }) => boolean>> = {
  ls: always,
  cat: always,
  head: always,
  tail: always,
  wc: always,
  pwd: always,
  echo: always,
  printf: (a) => !a.has("v", ""),
  grep: always,
  file: always,
  stat: always,
  du: always,
  df: always,
  diff: always,
  which: always,
  type: always,
  date: always,
  uname: always,
  cd: always,
  printenv: always,
  rg: (a) => noDynamic(a) && !a.has("", "pre") && !a.has("", "pre-glob") && !a.has("", "hostname-bin"),
  find: (a) => noDynamic(a) && !a.words.some((w) => FIND_ACTIONS.has(w.text) || w.text.startsWith("-fprint")),
  tree: (a) => noDynamic(a) && !a.has("o", ""),
  env: (a) => a.words.length === 0,
  command: (a) => a.has("v", "") || a.has("V", ""),
  git: (a, git) => {
    if (!git || !noDynamic(a) || git.globals.dynamic) return false;
    // --git-dir and --work-tree point git at a folder whose settings may run programs.
    if (git.globals.words.some((w) => w.text === "-c" || ["--exec-path", "--config-env", "--git-dir", "--work-tree"].some((f) => w.text.startsWith(f)))) return false;
    if (!GIT_READONLY_SUBS.has(git.sub)) return false;
    if (a.has("", "output") || a.has("", "ext-diff")) return false;
    if (git.sub === "branch") return a.positionals.length === 0 && !GIT_BRANCH_CHANGES.some((f) => a.has(f, "")) && !["delete", "move", "copy", "force", "set-upstream-to", "unset-upstream", "edit-description"].some((l) => a.has("", l));
    if (git.sub === "remote") return a.positionals.length === 0;
    return true;
  },
};

// find actions that run a program or write files.
export const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fls"]);

// Programs that run another program. The guard skips their options and
// classifies the program they run.
export type WrapperSpec = {
  valueOptions: readonly string[]; // options followed by a separate value
  positionalsBefore?: number; // values before the program, such as timeout's duration
  lookupFlags?: readonly string[]; // flags that make it look a name up instead of running it
  assignments?: boolean; // NAME=value words before the program, as env takes
};

export const WRAPPERS: Readonly<Record<string, WrapperSpec>> = {
  env: { valueOptions: ["-u", "--unset", "-C", "--chdir"], assignments: true },
  xargs: { valueOptions: ["-I", "-L", "-n", "-P", "-s", "-d", "-E", "-a", "--arg-file", "--delimiter", "--max-args", "--max-procs", "--max-lines", "--replace", "--eof"] },
  nohup: { valueOptions: [] },
  time: { valueOptions: [] },
  timeout: { valueOptions: ["-s", "--signal", "-k", "--kill-after"], positionalsBefore: 1 },
  command: { valueOptions: [], lookupFlags: ["-v", "-V"] },
  exec: { valueOptions: ["-a"] },
  nice: { valueOptions: ["-n", "--adjustment"] },
  stdbuf: { valueOptions: ["-i", "-o", "-e", "--input", "--output", "--error"] },
  builtin: { valueOptions: [] },
  caffeinate: { valueOptions: ["-t", "-w"] },
};
