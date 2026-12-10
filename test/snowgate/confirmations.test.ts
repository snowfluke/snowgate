import { test } from "node:test";
import assert from "node:assert/strict";
import { Confirmations, formatConfirmNotice, type ConfirmNotice } from "../../src/snowgate/confirmations.ts";

function setup() {
  let clock = 1_000_000;
  const notices: ConfirmNotice[] = [];
  const c = new Confirmations({ now: () => clock, onNotice: (n) => notices.push(n) });
  const codeOf = (command: string) => {
    const n = notices.findLast((x) => x.kind === "new" && x.command === command);
    return n && n.kind === "new" ? n.code : "";
  };
  return { c, notices, codeOf, advance: (ms: number) => (clock += ms) };
}

const wrongFor = (code: string) => (code === "000000" ? "000001" : "000000");

test("a new command gets a pending entry and a 6-digit code in the terminal", () => {
  const { c, notices, codeOf } = setup();
  assert.deepEqual(c.check("git push", "pushes to a remote repository", undefined), { kind: "pending", reason: "pushes to a remote repository" });
  assert.equal(notices.length, 1);
  assert.match(codeOf("git push"), /^\d{6}$/);
});

test("asking again without a code reminds the person and keeps the same code", () => {
  const { c, notices, codeOf } = setup();
  c.check("git push", "r", undefined);
  const code = codeOf("git push");
  assert.equal(c.check("git push", "r", undefined).kind, "pending");
  assert.equal(notices.at(-1)!.kind, "reminder");
  assert.equal(notices.filter((n) => n.kind === "new").length, 1);
  assert.equal(c.check("git push", "r", code).kind, "run");
});

test("the right code runs the command once; the same code again opens a new entry", () => {
  const { c, notices, codeOf } = setup();
  c.check("git push", "r", undefined);
  const code = codeOf("git push");
  assert.deepEqual(c.check("git push", "r", `${code.slice(0, 3)} ${code.slice(3)}`), { kind: "run" });
  assert.equal(c.check("git push", "r", code).kind, "pending");
  assert.equal(notices.filter((n) => n.kind === "new").length, 2);
});

test("a code applies to its own command only", () => {
  const { c, codeOf } = setup();
  c.check("git push", "r", undefined);
  c.check("npm publish", "r", undefined);
  assert.equal(c.check("npm publish", "r", codeOf("git push")).kind, codeOf("git push") === codeOf("npm publish") ? "run" : "wrong_code");
});

test("3 wrong codes cancel the entry", () => {
  const { c, codeOf } = setup();
  c.check("git push", "r", undefined);
  const wrong = wrongFor(codeOf("git push"));
  assert.deepEqual(c.check("git push", "r", wrong), { kind: "wrong_code", attemptsLeft: 2 });
  assert.deepEqual(c.check("git push", "r", wrong), { kind: "wrong_code", attemptsLeft: 1 });
  assert.deepEqual(c.check("git push", "r", wrong), { kind: "failed" });
  assert.equal(c.check("git push", "r", undefined).kind, "pending"); // a new entry
});

test("after 5 minutes the code expires and a new one is issued", () => {
  const { c, codeOf, advance } = setup();
  c.check("git push", "r", undefined);
  const first = codeOf("git push");
  advance(5 * 60_000);
  assert.equal(c.check("git push", "r", first).kind, "pending");
  assert.notEqual(codeOf("git push"), "");
});

test("a 6th pending entry expires the oldest", () => {
  const { c, codeOf } = setup();
  for (let i = 0; i < 6; i++) c.check(`cmd ${i}`, "r", undefined);
  const oldest = codeOf("cmd 0");
  assert.equal(c.check("cmd 0", "r", oldest).kind, "pending"); // gone, so it opens again
  assert.equal(c.check("cmd 5", "r", codeOf("cmd 5")).kind, "run");
});

test("10 wrong codes in total lock confirmations until restart, with one locked notice", () => {
  const { c, notices, codeOf } = setup();
  for (let i = 0; i < 10; i++) {
    const command = `cmd ${Math.floor(i / 2)}`;
    if (i % 2 === 0) c.check(command, "r", undefined);
    c.check(command, "r", wrongFor(codeOf(command)));
  }
  assert.equal(notices.filter((n) => n.kind === "locked").length, 1);
  assert.deepEqual(c.check("other", "r", undefined), { kind: "locked" });
  assert.deepEqual(c.check("cmd 0", "r", codeOf("cmd 0")), { kind: "locked" });
});

test("the terminal notice prints the whole command, with control characters made visible", () => {
  const command = `git push origin main ${"x".repeat(300)}\r\x1b[2K echo hidden`;
  const text = formatConfirmNotice({ kind: "new", command, reason: "pushes to a remote repository", code: "482913", at: new Date(0) });
  assert.ok(text.includes("x".repeat(300)));
  assert.ok(text.includes("\\x0d\\x1b[2K echo hidden"));
  assert.doesNotMatch(text.replaceAll("\n", ""), /[\x00-\x1f\x7f-\x9f]/);
  assert.match(text, /Confirmation code: 482 913/);
  assert.match(text, /Why it needs your OK: pushes to a remote repository/);
});
