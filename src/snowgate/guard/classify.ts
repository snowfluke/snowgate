// Decides how much a shell command may do before it runs: readonly (no
// Gemini card), allowed (Gemini's card), confirm (the person's code) or
// blocked. Every simple command in the string is checked, including those in
// $( … ), backticks, bash -c, eval, find -exec and wrappers such as env or
// xargs; the strictest verdict wins.
import fs from "node:fs";
import path from "node:path";
import { entryExists, isInside, locate } from "../paths.ts";
import { isReservedWord, parseCommand, type SimpleCommand, type Word } from "./parse.ts";
import {
  ASSIGNING,
  BLOCKED_PREFIXES,
  BLOCKED_PROGRAMS,
  DANGEROUS_GIT_KEY,
  DOWNLOADERS,
  HARMLESS_PATHS,
  INTERPRETERS,
  isGitInternal,
  PRIVILEGE_WORDS,
  NON_PATH_PROGRAMS,
  READONLY,
  REASON,
  RM_FORCE_OR_RECURSIVE,
  RULES,
  SECRET_PATHS,
  SHELLS,
  WRAPPERS,
  type Args,
  type Tier,
} from "./rules.ts";

export type Verdict =
  | { kind: "readonly" }
  | { kind: "allowed" }
  | { kind: "confirm"; reasons: string[] }
  | { kind: "blocked"; reasons: string[] };

const MAX_DEPTH = 8;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SPECIAL_VAR = /^([0-9]+|[@*#?$!_-])$/;
const HOME_VAR = /^(\$HOME|\$\{HOME\})(?=$|[\\/])/;
const OTHER_USER_HOME = /^~[^\\/]/;
const URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const WINDOWS_DRIVE = /^[a-zA-Z]:/;
// cmd /c, dir /s: Windows flags, not paths.
const SLASH_FLAG = /^\/[A-Za-z?]$/;
const PROGRAM_SUFFIX = /\.(exe|cmd|bat|com)$/;
const GLOB_CHAR = /[*?[{]/;
// rm -rf with these at the folder root deletes everything in it; *.log does not.
const ROOT_WIPE_GLOB = /^(\.\/)?(\*|\.\*|\*\/|\*\/\*)$/;
const OUTPUT_OPS = new Set([">", ">>", "&>", "&>>", "<>"]);

// The directory commands run in. undefined: a cd went somewhere the guard cannot know.
type Cwd = { dir: string | undefined };

type Scope = {
  root: string; // the folder's real path
  homes: string[]; // the home folder, as given and as its real path
  home: string;
  findings: Findings;
  taint: Set<string>; // variables set inside the command, whose values the guard cannot see
  depth: number;
};

class Findings {
  private readonly reasons: Record<Tier, string[]> = { blocked: [], confirm: [] };
  private allowed = false;

  add(tier: Tier, reason: string): void {
    if (!this.reasons[tier].includes(reason)) this.reasons[tier].push(reason);
  }

  notReadonly(): void {
    this.allowed = true;
  }

  verdict(): Verdict {
    if (this.reasons.blocked.length > 0) return { kind: "blocked", reasons: this.reasons.blocked };
    if (this.reasons.confirm.length > 0) return { kind: "confirm", reasons: this.reasons.confirm };
    return this.allowed ? { kind: "allowed" } : { kind: "readonly" };
  }
}

export async function classify(command: string, ctx: { folder: string; home: string }): Promise<Verdict> {
  const root = fs.realpathSync.native(ctx.folder);
  let homeReal = ctx.home;
  try {
    homeReal = fs.realpathSync.native(ctx.home);
  } catch {
    // A home folder that does not exist keeps its given form.
  }
  const scope: Scope = { root, homes: [ctx.home, homeReal], home: ctx.home, findings: new Findings(), taint: new Set(), depth: 0 };
  if (command.trim() === "") return { kind: "blocked", reasons: [REASON.empty] };
  checkString(command, { dir: root }, scope);
  return scope.findings.verdict();
}

function checkString(src: string, cwd: Cwd, scope: Scope): void {
  if (scope.depth > MAX_DEPTH) {
    scope.findings.add("blocked", REASON.unparseable);
    return;
  }
  const parsed = parseCommand(src);
  if (parsed.kind === "unparseable") {
    scope.findings.add("blocked", REASON.unparseable);
    return;
  }
  checkChain(parsed.commands, cwd, scope);
}

function checkChain(commands: SimpleCommand[], start: Cwd, outer: Scope): void {
  const scope: Scope = { ...outer, taint: new Set([...outer.taint, ...assignedNames(commands)]) };
  let cwd: Cwd = { ...start };
  const programs: Array<{ name: string; args: Args } | undefined> = [];

  commands.forEach((cmd, i) => {
    for (const sub of cmd.subs) checkChain(sub, cwd, { ...scope, depth: scope.depth + 1 });
    const result = checkSimple(cmd, cwd, scope);
    programs.push(result.program);
    // A cd changes the directory for the commands after it, unless it ran in
    // a pipeline or in the background, where bash runs it in a subshell.
    const inPipeline = cmd.next === "|" || commands[i - 1]?.next === "|";
    if (result.cd && !inPipeline && cmd.next !== "&") cwd = result.cd;
  });

  checkStdinCode(commands, programs, scope);
}

// A shell or interpreter that reads its code from a pipe or a here-string
// runs code the guard cannot see; curl … | sh is the common case.
function checkStdinCode(commands: SimpleCommand[], programs: Array<{ name: string; args: Args } | undefined>, scope: Scope): void {
  let downloaded = false;
  commands.forEach((cmd, i) => {
    const program = programs[i];
    const piped = commands[i - 1]?.next === "|";
    if (program && runsStdin(program.name, program.args) && (piped || cmd.redirects.some((r) => r.op === "<<<"))) {
      scope.findings.add("blocked", downloaded ? REASON.downloadToShell : REASON.stdinCode);
    }
    if (program && DOWNLOADERS.has(program.name)) downloaded = true;
    if (cmd.next !== "|") downloaded = false;
  });
}

function runsStdin(name: string, args: Args): boolean {
  if (!INTERPRETERS.has(name)) return false;
  if (name === "iex" || name === "invoke-expression") return true;
  if (args.has("c", "") || args.has("e", "") || args.words.some((w) => w.text.toLowerCase() === "-command")) return false;
  const first = args.positionals[0];
  return args.has("s", "") || first === undefined || first === "-" || first === "/dev/stdin";
}

type SimpleResult = { program: { name: string; args: Args } | undefined; cd: Cwd | undefined };

function checkSimple(cmd: SimpleCommand, cwd: Cwd, scope: Scope): SimpleResult {
  const { findings } = scope;
  const cwdOutside = cwd.dir === undefined || !isInside(scope.root, cwd.dir);
  if (cwdOutside) findings.add("confirm", REASON.cwdOutside);
  let readonly = true;

  // NAME=value before the program: the value may be a path, and git or the
  // pager can be pointed at another program this way, so never read-only.
  let rest = cmd.words;
  while (rest[0]?.assignName !== undefined) {
    checkPath(valueOf(rest[0]), cwd, scope, { allWords: cwdOutside, mayWrite: true, secretsOnly: false });
    rest = rest.slice(1);
    readonly = false;
  }

  const unwrapped = unwrap(rest);
  if (unwrapped.kind === "unparseable") {
    findings.add("blocked", REASON.unparseable);
    return { program: undefined, cd: undefined };
  }
  if (unwrapped.kind === "dynamic") {
    findings.add("blocked", REASON.dynamicProgram);
    return { program: undefined, cd: undefined };
  }
  if (unwrapped.wrapped) readonly = false;
  const words = unwrapped.words;

  for (const r of cmd.redirects) {
    if (r.op === "dup" || r.op === "<<<" || !r.target) continue;
    const write = OUTPUT_OPS.has(r.op);
    if (write && !HARMLESS_PATHS.has(r.target.text)) readonly = false;
    checkPath(r.target, cwd, scope, { allWords: true, mayWrite: write, secretsOnly: false });
  }

  if (words.length === 0) {
    if (cmd.words.length > 0 || cmd.redirects.some((r) => r.op !== "dup")) findings.notReadonly();
    return { program: undefined, cd: undefined };
  }

  const name = programName(words[0]!)!;
  const isGit = name === "git";
  const git = isGit ? splitGit(words.slice(1)) : undefined;
  const args = git ? git.rest : toArgs(words.slice(1));
  const readonlyTest = READONLY[name];
  const readonlyCandidate = readonly && readonlyTest !== undefined && readonlyTest(args, git);

  // Every word other than a program name may be a path.
  const secretsOnly = NON_PATH_PROGRAMS.has(name);
  for (const w of cmd.words.slice(cmd.words.length - rest.length)) {
    if (unwrapped.programWords.has(w)) continue;
    checkWordPaths(w, cwd, scope, { allWords: cwdOutside && !secretsOnly, mayWrite: !readonlyCandidate, secretsOnly });
  }

  const blockedReason = BLOCKED_PROGRAMS[name] ?? BLOCKED_PREFIXES.find(([prefix]) => name.startsWith(prefix))?.[1];
  if (blockedReason) findings.add("blocked", blockedReason);

  for (const rule of RULES) {
    if (rule.program !== name) continue;
    if (rule.sub !== undefined && (git ? git.sub !== rule.sub : !args.positionals.includes(rule.sub))) continue;
    if (rule.test && !rule.test(args)) continue;
    findings.add(rule.tier, rule.reason);
  }
  const hasRules = name === "rm" || RULES.some((r) => r.program === name);
  if (hasRules && (args.dynamic || git?.globals.dynamic)) findings.add("confirm", REASON.dynamicArgs);
  if (git) {
    for (const value of git.configValues) if (DANGEROUS_GIT_KEY.test(value)) findings.add("confirm", REASON.gitConfigOption);
  }

  if (!secretsOnly && words.slice(1).some((w) => !w.expands && PRIVILEGE_WORDS.has(programName(w) ?? ""))) findings.add("confirm", REASON.hiddenPrivilege);
  if (name === "rm" && RM_FORCE_OR_RECURSIVE(args)) checkRm(args, cwd, scope);
  if (name === "trap") checkTrap(args, cwd, scope);
  if (name === "eval") checkEval(args, cwd, scope);
  if (SHELLS.has(name)) checkShellString(args, cwd, scope);
  if (name === "find") checkFindExec(args, cwd, scope);
  if (name === "watch") checkWatch(args, cwd, scope);

  if (!readonlyCandidate) findings.notReadonly();

  let cd: Cwd | undefined;
  if (name === "cd" || name === "pushd") cd = cdTarget(args, cwd, scope);
  if (name === "popd") cd = { dir: undefined };
  if (cd && (cd.dir === undefined || !isInside(scope.root, cd.dir))) findings.add("confirm", REASON.cwdOutside);
  return { program: { name, args }, cd };
}

type Unwrapped =
  | { kind: "ok"; words: Word[]; wrapped: boolean; programWords: Set<Word> }
  | { kind: "dynamic" }
  | { kind: "unparseable" };

// Removes env, xargs, nohup, timeout and the like, so the program they run is
// the one classified. env with nothing to run stays env.
function unwrap(words: Word[]): Unwrapped {
  let ws = words;
  let wrapped = false;
  const programWords = new Set<Word>();
  for (let guard = 0; guard < 20 && ws.length > 0; guard++) {
    const first = ws[0]!;
    if (isReservedWord(first)) return { kind: "unparseable" };
    const name = programName(first);
    if (name === undefined) return { kind: "dynamic" };
    programWords.add(first);
    if (name === "!") {
      ws = ws.slice(1);
      continue;
    }
    const spec = WRAPPERS[name];
    if (!spec) break;
    let i = 1;
    let lookup = false;
    while (i < ws.length) {
      const w = ws[i]!;
      if (spec.assignments && w.assignName !== undefined) {
        i++;
        continue;
      }
      if (w.text === "--") {
        i++;
        break;
      }
      if (name === "env" && (w.text === "-S" || w.text.startsWith("--split-string") || /^-[a-zA-Z]*S/.test(w.text))) return { kind: "unparseable" };
      if (w.text === "-" && name === "env") {
        i++;
        continue;
      }
      if (!w.text.startsWith("-") || w.text === "-") break;
      if (spec.lookupFlags?.includes(w.text)) lookup = true;
      i += spec.valueOptions.includes(w.text) ? 2 : 1;
    }
    i += spec.positionalsBefore ?? 0;
    if (lookup || i >= ws.length) {
      // env alone lists the environment and command -v only looks a name up;
      // exec, nohup and the rest with nothing after them run nothing.
      if (lookup || name === "env") break;
      return { kind: "ok", words: [], wrapped: true, programWords };
    }
    ws = ws.slice(i);
    wrapped = true;
  }
  return { kind: "ok", words: ws, wrapped, programWords };
}

// The program a word runs, as the guard's tables name it, or undefined when
// a variable, a pattern or command output decides it.
function programName(word: Word): string | undefined {
  if (word.expands || word.glob) return undefined;
  const base = word.text.split(/[\\/]/).pop() ?? "";
  if (base === "") return undefined;
  return base.toLowerCase().replace(PROGRAM_SUFFIX, "");
}

function toArgs(words: Word[]): Args {
  const shorts = new Set<string>();
  const longs = new Set<string>();
  const positionals: string[] = [];
  let flagsDone = false;
  for (const w of words) {
    const t = w.text;
    if (!flagsDone && t === "--") flagsDone = true;
    else if (!flagsDone && t.startsWith("--")) longs.add(t.slice(2).split("=")[0]!);
    else if (!flagsDone && t.startsWith("-") && t.length > 1) for (const ch of t.slice(1)) shorts.add(ch);
    else positionals.push(t);
  }
  return {
    words,
    positionals,
    has: (short, long) => (short !== "" && shorts.has(short)) || (long !== "" && longs.has(long)),
    dynamic: words.some((w) => w.expands),
  };
}

// git [global options] <subcommand> [arguments]
function splitGit(words: Word[]): { globals: Args; sub: string; rest: Args; configValues: string[] } {
  const configValues: string[] = [];
  let i = 0;
  while (i < words.length && words[i]!.text.startsWith("-")) {
    const t = words[i]!.text;
    if (t === "-c" || t === "--config-env") {
      configValues.push(words[i + 1]?.text ?? "");
      i += 2;
    } else if (t === "-C" || t === "--git-dir" || t === "--work-tree" || t === "--namespace" || t === "--exec-path") {
      i += 2;
    } else {
      if (t.startsWith("--config-env=")) configValues.push(t.slice("--config-env=".length));
      i++;
    }
  }
  return { globals: toArgs(words.slice(0, i)), sub: words[i]?.text ?? "", rest: toArgs(words.slice(i + 1)), configValues };
}

function valueOf(word: Word): Word {
  return { ...word, text: word.text.slice(word.text.indexOf("=") + 1), assignName: undefined };
}

type PathOpts = {
  allWords: boolean; // after a cd outside the folder, any word may name a file there
  mayWrite: boolean;
  secretsOnly: boolean; // for programs such as echo, whose arguments are not opened as files
};

// A word, and the value of a --flag=value or key=value word, may be a path.
function checkWordPaths(word: Word, cwd: Cwd, scope: Scope, opts: PathOpts): void {
  checkPath(word, cwd, scope, opts);
  const eq = word.text.indexOf("=");
  if (eq > 0) checkPath(valueOf(word), cwd, scope, { ...opts, allWords: false });
}

function looksLikePath(text: string): boolean {
  if (SLASH_FLAG.test(text)) return false;
  return text === "." || text === ".." || text.startsWith("~") || text.includes("/") || text.includes("\\") || WINDOWS_DRIVE.test(text);
}

function checkPath(word: Word, cwd: Cwd, scope: Scope, opts: PathOpts): void {
  const { findings } = scope;
  let text = word.text;
  if (HARMLESS_PATHS.has(text) || text === "") return;

  if (word.expands) {
    const home = HOME_VAR.exec(text);
    if (home && word.vars.length === 1 && !text.includes("$(") && !text.includes("`")) {
      text = `~${text.slice(home[0].length)}`;
    } else {
      if (opts.secretsOnly) return;
      // A variable set inside this command, command output, or a variable
      // that holds a path could point anywhere.
      const unknown = looksLikePath(text) || opts.allWords || word.vars.some((v) => scope.taint.has(v) || SPECIAL_VAR.test(v)) || text.includes("$(") || text.includes("`");
      if (unknown) findings.add("confirm", REASON.unknownPath(text));
      return;
    }
  }
  // A bare name is a path when it names something in the current folder, such as a symlink.
  const existing = cwd.dir !== undefined && !word.glob && entryExists(path.join(cwd.dir, text));
  if (!opts.allWords && !existing && !looksLikePath(text) && !word.glob) return;
  if (URL.test(text)) return;
  if (OTHER_USER_HOME.test(text)) {
    if (!opts.secretsOnly) findings.add("confirm", REASON.unknownPath(text));
    return;
  }
  if (word.glob) text = globBase(text);
  if (cwd.dir === undefined && !path.isAbsolute(text) && !text.startsWith("~")) {
    if (!opts.secretsOnly) findings.add("confirm", REASON.unknownPath(word.text));
    return;
  }

  const loc = locate(scope.root, text, { base: cwd.dir, home: scope.home });
  const secret = secretOf(loc.lexical, loc.real, scope.homes);
  if (secret) {
    findings.add("blocked", REASON.secret(secret));
    return;
  }
  if (opts.secretsOnly) return;
  if (!loc.inside) {
    findings.add("confirm", REASON.outside(loc.real ?? loc.lexical));
    return;
  }
  if (word.glob && loc.real && globMatchesLinkOut(loc.real, scope.root)) {
    findings.add("confirm", REASON.unknownPath(word.text));
    return;
  }
  if (opts.mayWrite && loc.real && isGitInternal(scope.root, loc.real)) findings.add("confirm", REASON.gitHooks);
}

// A pattern such as * or link* may match a symlink that leads outside the
// folder. ponytail: any such link in the pattern's folder counts, whether or
// not the pattern matches it; match the pattern if this asks too often.
function globMatchesLinkOut(dir: string, root: string): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((e) => {
    if (!e.isSymbolicLink()) return false;
    try {
      return !isInside(root, fs.realpathSync.native(path.join(dir, e.name)));
    } catch {
      return true; // a broken link
    }
  });
}

// The folder a glob such as src/*.ts or ../* starts from.
function globBase(text: string): string {
  const cut = text.search(GLOB_CHAR);
  const prefix = text.slice(0, cut);
  const slash = Math.max(prefix.lastIndexOf("/"), prefix.lastIndexOf("\\"));
  return slash < 0 ? "." : prefix.slice(0, slash + 1) || "/";
}

function secretOf(lexical: string, real: string | undefined, homes: string[]): string | undefined {
  for (const rel of SECRET_PATHS) {
    for (const home of homes) {
      const secret = path.join(home, rel);
      if (isInside(secret, lexical) || (real !== undefined && isInside(secret, real))) return `~/${rel}`;
    }
  }
  return undefined;
}

// rm -r or rm -f: blocked on /, the home folder, * at the folder root and
// anything outside; the folder root itself needs the person's code.
function checkRm(args: Args, cwd: Cwd, scope: Scope): void {
  const { findings } = scope;
  const targets = args.words.filter((w) => args.positionals.includes(w.text) && !(w.text.startsWith("-") && w.text !== "-"));
  for (const w of targets) {
    let text = w.text;
    if (w.expands) {
      const home = HOME_VAR.exec(w.text);
      if (!home || w.vars.length !== 1) continue; // checkPath already asked for the person's code
      text = `~${w.text.slice(home[0].length)}`;
    }
    if (w.glob && cwd.dir !== undefined) {
      const base = locate(scope.root, globBase(text), { base: cwd.dir, home: scope.home });
      if (base.real === scope.root && ROOT_WIPE_GLOB.test(text)) {
        findings.add("blocked", REASON.rmGlobRoot);
        continue;
      }
    }
    if (cwd.dir === undefined && !path.isAbsolute(text) && !text.startsWith("~")) {
      findings.add("blocked", REASON.rmOutside(text));
      continue;
    }
    const loc = locate(scope.root, w.glob ? globBase(text) : text, { base: cwd.dir, home: scope.home });
    const target = loc.real ?? loc.lexical;
    const isRootOfDisk = path.parse(target).root === target;
    const holdsHome = scope.homes.some((h) => isInside(target, h));
    if (isRootOfDisk || holdsHome || !loc.inside) findings.add("blocked", REASON.rmOutside(target));
    // A pattern such as *.log deletes some files in the folder, not the folder itself.
    else if (target === scope.root && !w.glob) findings.add("confirm", REASON.rmRoot);
  }
}

function checkEval(args: Args, cwd: Cwd, scope: Scope): void {
  if (args.dynamic) {
    scope.findings.add("blocked", REASON.dynamicEval);
    return;
  }
  checkString(args.words.map((w) => w.text).join(" "), cwd, { ...scope, depth: scope.depth + 1 });
}

// bash -c "…": after the options, the first argument is the code, which the
// guard classifies like the outer command. Without -c it is a script file,
// which the guard does not read.
function checkShellString(args: Args, cwd: Cwd, scope: Scope): void {
  const words = args.words;
  let hasC = false;
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i]!;
    if (w.expands) {
      // An option from a variable could be -c with any code after it.
      scope.findings.add("blocked", REASON.dynamicEval);
      return;
    }
    const t = w.text;
    if (t === "--" || t === "-") {
      i++;
      break;
    }
    if (["-o", "+o", "-O", "+O", "--rcfile", "--init-file"].includes(t)) {
      i++;
      continue;
    }
    if (t.startsWith("--")) continue;
    if (t.startsWith("-") || t.startsWith("+")) {
      if (t.startsWith("-") && t.slice(1).includes("c")) hasC = true;
      continue;
    }
    break;
  }
  if (!hasC) return;
  const script = words[i];
  if (!script) return;
  if (script.expands) {
    scope.findings.add("blocked", REASON.dynamicEval);
    return;
  }
  checkString(script.text, cwd, { ...scope, depth: scope.depth + 1 });
}

// trap 'code' EXIT runs code later, in the same shell.
function checkTrap(args: Args, cwd: Cwd, scope: Scope): void {
  const code = args.words.find((w) => !w.text.startsWith("-"));
  if (!code) return;
  if (code.expands) {
    scope.findings.add("blocked", REASON.dynamicEval);
    return;
  }
  if (code.text.trim() !== "") checkString(code.text, cwd, { ...scope, depth: scope.depth + 1 });
}

// find … -exec cmd {} ; runs cmd for every file.
function checkFindExec(args: Args, cwd: Cwd, scope: Scope): void {
  const words = args.words;
  for (let i = 0; i < words.length; i++) {
    if (!["-exec", "-execdir", "-ok", "-okdir"].includes(words[i]!.text)) continue;
    let end = i + 1;
    while (end < words.length && words[end]!.text !== ";" && words[end]!.text !== "+") end++;
    const inner: SimpleCommand = { words: words.slice(i + 1, end), redirects: [], subs: [], next: "end" };
    if (inner.words.length > 0) checkSimple(inner, cwd, { ...scope, depth: scope.depth + 1 });
    i = end;
  }
}

// watch joins its arguments and runs them with sh -c.
function checkWatch(args: Args, cwd: Cwd, scope: Scope): void {
  let i = 0;
  while (i < args.words.length && args.words[i]!.text.startsWith("-")) {
    i += ["-n", "--interval"].includes(args.words[i]!.text) ? 2 : 1;
  }
  const rest = args.words.slice(i);
  if (rest.some((w) => w.expands)) {
    scope.findings.add("blocked", REASON.dynamicEval);
    return;
  }
  if (rest.length > 0) checkString(rest.map((w) => w.text).join(" "), cwd, { ...scope, depth: scope.depth + 1 });
}

function cdTarget(args: Args, cwd: Cwd, scope: Scope): Cwd {
  const target = args.words.find((w) => !w.text.startsWith("-") || w.text === "-");
  if (!target) return { dir: scope.home };
  if (target.text === "-" || target.expands || target.glob || cwd.dir === undefined) return { dir: undefined };
  const loc = locate(scope.root, target.text, { base: cwd.dir, home: scope.home });
  return { dir: loc.real ?? loc.lexical };
}

// Names of the variables a command string sets, so a later $NAME counts as unknown.
function assignedNames(commands: SimpleCommand[]): string[] {
  const names: string[] = [];
  for (const cmd of commands) {
    let i = 0;
    for (; i < cmd.words.length && cmd.words[i]!.assignName !== undefined; i++) names.push(cmd.words[i]!.assignName!);
    const program = cmd.words[i];
    if (!program || program.expands || !ASSIGNING.has(program.text)) continue;
    for (const w of cmd.words.slice(i + 1)) {
      if (w.assignName !== undefined) names.push(w.assignName);
      else if (NAME.test(w.text)) names.push(w.text);
    }
  }
  return names;
}
