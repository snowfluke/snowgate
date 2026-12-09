import { test } from "node:test";
import assert from "node:assert/strict";
import { Approvals, type ApprovalNotice } from "../../src/oauth/approvals.ts";

const REDIRECT = "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-abc";

function setup() {
  let clock = 1_000_000;
  const notices: ApprovalNotice[] = [];
  const approvals = new Approvals({ now: () => clock, onNotice: (n) => notices.push(n) });
  const open = () =>
    approvals.open({ clientId: "c1", redirectUri: REDIRECT, codeChallenge: "ch", scopes: ["mcp"], state: "s" });
  const advance = (ms: number) => {
    clock += ms;
  };
  return { approvals, notices, open, advance };
}

function codes(notices: ApprovalNotice[]): string[] {
  return notices.flatMap((n) => (n.kind === "code" ? [n.code] : []));
}
function codeAt(notices: ApprovalNotice[], i: number): string {
  return codes(notices)[i]!;
}
function lastCode(notices: ApprovalNotice[]): string {
  return codes(notices).at(-1)!;
}

function openedId(result: ReturnType<Approvals["open"]>): string {
  assert.equal(result.kind, "opened");
  return result.kind === "opened" ? result.request.id : "";
}

test("open → notice has an 8-digit code and the redirect host", () => {
  const { notices, open } = setup();
  openedId(open());
  assert.equal(notices.length, 1);
  const notice = notices[0]!;
  assert.equal(notice.kind, "code");
  assert.match(codeAt(notices, 0), /^\d{8}$/);
  assert.equal(notice.kind === "code" && notice.redirectHost, "oauth-redirect.googleusercontent.com");
});

test("submit with the right code → approved, then the same id is unknown", () => {
  const { approvals, notices, open } = setup();
  const id = openedId(open());
  const result = approvals.submit(id, codeAt(notices, 0));
  assert.equal(result.kind, "approved");
  assert.equal(result.kind === "approved" && result.request.clientId, "c1");
  assert.deepEqual(approvals.submit(id, codeAt(notices, 0)), { kind: "unknown" });
});

test("4 wrong codes count down, the 5th fails the request", () => {
  const { approvals, notices, open } = setup();
  const id = openedId(open());
  const wrong = codeAt(notices, 0) === "00000000" ? "11111111" : "00000000";
  for (const left of [4, 3, 2, 1]) {
    assert.deepEqual(approvals.submit(id, wrong), { kind: "wrong_code", attemptsLeft: left });
  }
  assert.deepEqual(approvals.submit(id, wrong), { kind: "failed" });
  assert.deepEqual(approvals.submit(id, codeAt(notices, 0)), { kind: "unknown" });
});

test("submit after 10 minutes → expired", () => {
  const { approvals, notices, open, advance } = setup();
  const id = openedId(open());
  advance(10 * 60_000 + 1);
  assert.deepEqual(approvals.submit(id, codeAt(notices, 0)), { kind: "expired" });
});

test("a 4th open while 3 are pending → too_many_pending, until one expires", () => {
  const { open, advance } = setup();
  openedId(open());
  advance(60_000);
  openedId(open());
  openedId(open());
  assert.deepEqual(open(), { kind: "too_many_pending" });
  advance(9 * 60_000 + 1);
  openedId(open());
});

test("20 failed attempts across requests → locked for open and submit", () => {
  const { approvals, notices, open } = setup();
  let failures = 0;
  while (failures < 20) {
    const id = openedId(open());
    const code = lastCode(notices);
    const wrong = code === "00000000" ? "11111111" : "00000000";
    for (let i = 0; i < 5 && failures < 20; i++) {
      approvals.submit(id, wrong);
      failures++;
    }
  }
  assert.deepEqual(open(), { kind: "locked" });
  assert.deepEqual(approvals.submit("any", "12345678"), { kind: "locked" });
  // The terminal must say so, once, so the person learns of the attack.
  assert.equal(notices.filter((n) => n.kind === "locked").length, 1);
  assert.equal(notices.filter((n) => n.kind === "wrong_code").length, 20);
});

test("a code of the wrong length is a wrong code, not a crash", () => {
  const { approvals, open } = setup();
  const id = openedId(open());
  assert.deepEqual(approvals.submit(id, "123"), { kind: "wrong_code", attemptsLeft: 4 });
});
