// Text that leaves Snowgate: tool results going to Gemini, and lines going to
// the person's terminal.
import type { SnowgateDeps } from "./deps.ts";

const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/g;
const LOG_ARG_MAX = 120;

// Gemini controls commands, paths and notes. Raw control characters in them
// could move the cursor or erase a line, and hide what the person approves.
export function terminalSafe(text: string): string {
  return text.replace(CONTROL_CHARS, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

// The one terminal line per tool call. It never carries file contents or output.
export function logCall(deps: SnowgateDeps, tool: string, arg: string, status: string): void {
  const safe = terminalSafe(arg);
  const shown = safe.length > LOG_ARG_MAX ? `${safe.slice(0, LOG_ARG_MAX)}…` : safe;
  deps.log(`${tool} ${shown} → ${status}`);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

// Keeps the start and the end (errors usually come last), and says how to get the rest.
// alreadyCut counts characters a caller dropped before (runShell keeps a bounded buffer).
export function cutMiddle(text: string, maxChars: number, hint: string, alreadyCut = 0): string {
  if (text.length <= maxChars && alreadyCut === 0) return text;
  let headEnd = Math.floor(maxChars / 3);
  let tailStart = text.length - (maxChars - headEnd);
  // Never split a UTF-16 surrogate pair, which would corrupt one character.
  if (isHighSurrogate(text.charCodeAt(headEnd - 1))) headEnd--;
  if (isHighSurrogate(text.charCodeAt(tailStart - 1))) tailStart++;
  const cut = Math.max(tailStart - headEnd, 0) + alreadyCut;
  if (tailStart < headEnd) tailStart = headEnd;
  return `${text.slice(0, headEnd)}\n… [${cut} characters cut; ${hint}] …\n${text.slice(tailStart)}`;
}
