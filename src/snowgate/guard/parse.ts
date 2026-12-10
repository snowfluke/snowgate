// A scanner for the subset of bash that Gemini's commands use. It fails
// closed: anything it does not model (here-docs, subshells, functions,
// process substitution, $'…' quoting) is "unparseable", and the guard blocks
// it, as the user's git guardrail hook does.

export type Word = {
  text: string; // quotes removed; $NAME, ${…} and $(…) kept as written
  expands: boolean; // a variable or command output decides part of it
  glob: boolean; // an unquoted *, ?, […] or {a,b} that bash would expand
  vars: string[]; // names of the variables it reads
  assignName: string | undefined; // NAME when the word is NAME=value
};

export type Redirect = {
  op: string; // ">", ">>", "<", "<>", "&>", "&>>", ">&" (to a file), "<<<", or "dup" for 2>&1 and the like
  target: Word | undefined; // undefined for "dup"
};

export type Separator = ";" | "&&" | "||" | "|" | "&" | "end";

export type SimpleCommand = {
  words: Word[];
  redirects: Redirect[];
  subs: SimpleCommand[][]; // the commands inside $( … ) and backticks in this command
  next: Separator; // the operator after this command
};

export type Parsed = { kind: "ok"; commands: SimpleCommand[] } | { kind: "unparseable"; reason: string };

const MAX_DEPTH = 8;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NAME_START = /[A-Za-z_]/;
const NAME_CHAR = /[A-Za-z0-9_]/;
const SPECIAL_VAR = /[0-9@*#?$!_-]/;
const DIGITS = /^[0-9]+$/;
const BRACKET_GLOB = /\[[^\]]*\]/;
const BRACE_GLOB = /\{[^{}]*(,|\.\.)[^{}]*\}/;
const BRACE_VAR = /^[#!]?([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!_-])/;
// Words bash reads as syntax at the start of a command; the guard does not model them.
const RESERVED = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "select", "function", "coproc", "{", "}", "[[", "]]"]);

class Unparseable extends Error {}

export function parseCommand(command: string): Parsed {
  try {
    const parser = new Parser(command, 0);
    const commands = parser.sequence(false);
    if (parser.pos < command.length) throw new Unparseable("unexpected )");
    return { kind: "ok", commands };
  } catch (err) {
    if (err instanceof Unparseable) return { kind: "unparseable", reason: err.message };
    throw err;
  }
}

class Parser {
  pos = 0;
  private readonly src: string;
  private readonly depth: number;

  constructor(src: string, depth: number) {
    if (depth > MAX_DEPTH) throw new Unparseable("nested too deeply");
    this.src = src;
    this.depth = depth;
  }

  private peek(offset = 0): string {
    return this.src[this.pos + offset] ?? "";
  }

  // A list of simple commands joined by ; && || | & and newlines. With
  // inParens, it ends at the ) that closes $( … ).
  sequence(inParens: boolean): SimpleCommand[] {
    const commands: SimpleCommand[] = [];
    let current = emptyCommand();
    const finish = (sep: Separator) => {
      const empty = current.words.length === 0 && current.redirects.length === 0;
      if (empty) {
        // A blank line or a leading ; is harmless; an operator with nothing before it is a syntax error.
        if (sep === "&&" || sep === "||" || sep === "|" || sep === "&") throw new Unparseable(`nothing before ${sep}`);
        const last = commands.at(-1);
        if (sep === "end" && last && (last.next === "&&" || last.next === "||" || last.next === "|")) {
          throw new Unparseable(`nothing after ${last.next}`);
        }
        return;
      }
      current.next = sep;
      commands.push(current);
      current = emptyCommand();
    };

    while (this.pos < this.src.length) {
      const c = this.peek();
      if (c === " " || c === "\t") {
        this.pos++;
      } else if (c === "\n") {
        this.pos++;
        finish(";");
      } else if (c === "#") {
        while (this.pos < this.src.length && this.peek() !== "\n") this.pos++;
      } else if (c === ";") {
        if (this.peek(1) === ";" || this.peek(1) === "&") throw new Unparseable("case syntax");
        this.pos++;
        finish(";");
      } else if (c === "&" && this.peek(1) === "&") {
        this.pos += 2;
        finish("&&");
      } else if (c === "&" && this.peek(1) === ">") {
        this.redirect(current, "");
      } else if (c === "&") {
        this.pos++;
        finish("&");
      } else if (c === "|") {
        if (this.peek(1) === "|") {
          this.pos += 2;
          finish("||");
        } else {
          this.pos += this.peek(1) === "&" ? 2 : 1;
          finish("|");
        }
      } else if (c === "<" || c === ">") {
        this.redirect(current, "");
      } else if (c === "(") {
        throw new Unparseable("subshells and functions");
      } else if (c === ")") {
        if (!inParens) throw new Unparseable("unexpected )");
        this.pos++;
        finish("end");
        return commands;
      } else {
        const word = this.word(current);
        // A word of digits right before < or > names a file descriptor: 2>err.txt.
        if (DIGITS.test(word.raw) && (this.peek() === "<" || this.peek() === ">")) {
          this.redirect(current, word.raw);
        } else {
          current.words.push(word.word);
        }
      }
    }
    if (inParens) throw new Unparseable("unclosed $(");
    finish("end");
    return commands;
  }

  private redirect(cmd: SimpleCommand, fd: string): void {
    const two = this.src.slice(this.pos, this.pos + 2);
    const three = this.src.slice(this.pos, this.pos + 3);
    let op: string;
    if (three === "<<<") op = "<<<";
    else if (two === "<<") throw new Unparseable("here-documents");
    else if (two === "<(" || two === ">(") throw new Unparseable("process substitution");
    else if (three === "&>>") op = "&>>";
    else if (two === "&>") op = "&>";
    else if (two === ">>") op = ">>";
    else if (two === ">|") op = ">";
    else if (two === "<>") op = "<>";
    else if (two === ">&" || two === "<&") op = ">&";
    else op = this.peek();
    this.pos += op === ">&" ? 2 : op.length;
    if (two === ">|") this.pos++;

    if (op === ">&") {
      // 2>&1, >&2 and >&- copy or close a descriptor; >&file writes to a file.
      const m = /^([0-9]+|-)/.exec(this.src.slice(this.pos));
      if (m) {
        this.pos += m[0].length;
        cmd.redirects.push({ op: "dup", target: undefined });
        return;
      }
      op = "&>";
    }
    while (this.peek() === " " || this.peek() === "\t") this.pos++;
    const c = this.peek();
    if (c === "" || c === "\n" || ";&|<>()".includes(c)) throw new Unparseable(`no file after ${fd}${op}`);
    cmd.redirects.push({ op, target: this.word(cmd).word });
  }

  // Reads one word. raw is the word's unquoted literal text, used to spot
  // descriptor numbers and globs.
  private word(cmd: SimpleCommand): { word: Word; raw: string } {
    let text = "";
    let raw = ""; // unquoted literal characters; quoted ones become "_"
    let expands = false;
    let glob = false;
    let plainSoFar = true; // no quotes or expansions yet: NAME= is still an assignment
    let assignName: string | undefined;
    const vars: string[] = [];

    const expansion = (inQuotes: boolean) => {
      const next = this.peek(1);
      if (next === "(") {
        if (this.peek(2) === "(") throw new Unparseable("arithmetic $(( ))");
        this.pos += 2;
        const inner = new Parser(this.src, this.depth + 1);
        inner.pos = this.pos;
        cmd.subs.push(inner.sequence(true));
        text += this.src.slice(this.pos - 2, inner.pos);
        this.pos = inner.pos;
        expands = true;
      } else if (next === "{") {
        const close = this.src.indexOf("}", this.pos + 2);
        if (close < 0) throw new Unparseable("unclosed ${");
        const body = this.src.slice(this.pos + 2, close);
        if (body.includes("$(") || body.includes("`") || body.includes("${")) throw new Unparseable("nested expansion in ${ }");
        const m = BRACE_VAR.exec(body);
        if (!m) throw new Unparseable("unknown ${ } form");
        vars.push(m[1]!);
        text += this.src.slice(this.pos, close + 1);
        this.pos = close + 1;
        expands = true;
      } else if (next === "'" || next === '"') {
        if (!inQuotes) throw new Unparseable("$'…' and $\"…\" quoting");
        text += "$";
        this.pos++;
      } else if (NAME_START.test(next)) {
        let end = this.pos + 1;
        while (end < this.src.length && NAME_CHAR.test(this.src[end]!)) end++;
        vars.push(this.src.slice(this.pos + 1, end));
        text += this.src.slice(this.pos, end);
        this.pos = end;
        expands = true;
      } else if (next !== "" && SPECIAL_VAR.test(next)) {
        vars.push(next);
        text += `$${next}`;
        this.pos += 2;
        expands = true;
      } else {
        text += "$";
        this.pos++;
        return;
      }
      plainSoFar = false;
    };

    const backtick = () => {
      let body = "";
      let i = this.pos + 1;
      for (;;) {
        const ch = this.src[i];
        if (ch === undefined) throw new Unparseable("unclosed backtick");
        if (ch === "`") break;
        if (ch === "\\" && (this.src[i + 1] === "`" || this.src[i + 1] === "\\" || this.src[i + 1] === "$")) {
          body += this.src[i + 1];
          i += 2;
          continue;
        }
        body += ch;
        i++;
      }
      const inner = new Parser(body, this.depth + 1);
      cmd.subs.push(inner.sequence(false));
      text += this.src.slice(this.pos, i + 1);
      this.pos = i + 1;
      expands = true;
      plainSoFar = false;
    };

    while (this.pos < this.src.length) {
      const c = this.peek();
      if (c === " " || c === "\t" || c === "\n" || ";&|<>()".includes(c)) break;
      if (c === "\\") {
        const next = this.peek(1);
        if (next === "") throw new Unparseable("a backslash at the end");
        this.pos += 2;
        if (next === "\n") continue;
        text += next;
        raw += "_";
        plainSoFar = false;
      } else if (c === "'") {
        const close = this.src.indexOf("'", this.pos + 1);
        if (close < 0) throw new Unparseable("an unclosed quote");
        const body = this.src.slice(this.pos + 1, close);
        text += body;
        raw += "_".repeat(body.length);
        this.pos = close + 1;
        plainSoFar = false;
      } else if (c === '"') {
        this.pos++;
        plainSoFar = false;
        for (;;) {
          const d = this.peek();
          if (d === "") throw new Unparseable("an unclosed quote");
          if (d === '"') {
            this.pos++;
            break;
          }
          if (d === "\\") {
            const next = this.peek(1);
            if (next === "") throw new Unparseable("an unclosed quote");
            if ("$`\"\\\n".includes(next)) {
              if (next !== "\n") text += next;
              this.pos += 2;
            } else {
              text += "\\";
              this.pos++;
            }
          } else if (d === "$") {
            expansion(true);
          } else if (d === "`") {
            backtick();
          } else {
            text += d;
            this.pos++;
          }
          raw += "_";
        }
      } else if (c === "$") {
        expansion(false);
        raw += "_";
      } else if (c === "`") {
        backtick();
        raw += "_";
      } else {
        if (c === "=" && plainSoFar && assignName === undefined && NAME.test(text)) assignName = text;
        if (c === "*" || c === "?") glob = true;
        text += c;
        raw += c;
        this.pos++;
      }
    }
    if (BRACKET_GLOB.test(raw) || BRACE_GLOB.test(raw)) glob = true;
    return { word: { text, expands, glob, vars, assignName }, raw };
  }
}

function emptyCommand(): SimpleCommand {
  return { words: [], redirects: [], subs: [], next: "end" };
}

// Reserved words are only syntax at the start of a command.
export function isReservedWord(word: Word): boolean {
  return !word.expands && RESERVED.has(word.text);
}
