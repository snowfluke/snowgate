import { test } from "node:test";
import assert from "node:assert/strict";
import { CommandApprovals, formatApprovalNotice, type ApprovalNotice } from "../../src/snowgate/commandApprovals.ts";

function setup() {
  let clock = 1_000_000;
  const notices: ApprovalNotice[] = [];
  const a = new CommandApprovals({ now: () => clock, onNotice: (n) => notices.push(n) });
  return { a, notices, advance: (ms: number) => (clock += ms) };
}
const run = { tool: "run_command", timeoutSeconds: 30 } as const;

test("a requested command runs once through take, and the tool gets a new name on every call", () => {
  const { a, notices } = setup();
  const first = a.toolName();
  assert.match(first, /^approve_command_[0-9a-f]{6}$/);
  a.request("git push", "pushes to a remote repository", run);
  assert.equal(notices.at(-1)!.kind, "requested");
  assert.deepEqual(a.take("git push"), { kind: "approved", pending: run });
  assert.equal(notices.at(-1)!.kind, "approved");
  assert.notEqual(a.toolName(), first);
  const second = a.toolName();
  assert.deepEqual(a.take("git push"), { kind: "not_pending" });
  assert.notEqual(a.toolName(), second);
});

test("take only runs the exact command that was requested", () => {
  const { a } = setup();
  a.request("git push origin main", "r", run);
  assert.equal(a.take("git push origin main --force").kind, "not_pending");
  assert.equal(a.take("git push origin main").kind, "approved");
});

test("asking again refreshes the entry and prints a reminder", () => {
  const { a, notices, advance } = setup();
  a.request("git push", "r", run);
  advance(4 * 60_000);
  a.request("git push", "r", { tool: "start_process", name: "x" });
  assert.equal(notices.at(-1)!.kind, "reminder");
  advance(4 * 60_000); // 8 minutes after the first request, 4 after the second
  assert.deepEqual(a.take("git push"), { kind: "approved", pending: { tool: "start_process", name: "x" } });
});

test("an approval expires after 5 minutes", () => {
  const { a, advance } = setup();
  a.request("git push", "r", run);
  advance(5 * 60_000);
  assert.equal(a.take("git push").kind, "not_pending");
});

test("a 6th pending command pushes out the oldest", () => {
  const { a } = setup();
  for (let i = 0; i < 6; i++) a.request(`cmd ${i}`, "r", run);
  assert.equal(a.take("cmd 0").kind, "not_pending");
  assert.equal(a.take("cmd 5").kind, "approved");
});

test("the terminal notice prints the whole command, with control characters made visible", () => {
  const command = `git push origin main ${"x".repeat(300)}\r\x1b[2K echo hidden`;
  const text = formatApprovalNotice({ kind: "requested", command, reason: "pushes to a remote repository", at: new Date(0) });
  assert.ok(text.includes("x".repeat(300)));
  assert.ok(text.includes("\\x0d\\x1b[2K echo hidden"));
  assert.doesNotMatch(text.replaceAll("\n", ""), /[\x00-\x1f\x7f-\x9f]/);
  assert.match(text, /Why it needs your OK: pushes to a remote repository/);
  assert.match(text, /Allow in Gemini's card/);
});
