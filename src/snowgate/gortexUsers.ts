// Which Snowgate processes use the Gortex daemon on this computer. Several
// Snowgates can run at once: one per project with --port (issue #20), and the
// --aistudio one next to the usual one. The daemon is shared, so a Snowgate
// that started it must not stop it while another Snowgate still uses it.
//
// Daemon, as Snowgate sees it:
//   not running        → running, marked     a Snowgate's start finds it stopped and starts it
//   running, marked    → running, marked     a Snowgate stops while another live one is listed
//   running, marked    → stopped             the last live Snowgate stops (end state)
//   running, unmarked  → running, unmarked   any Snowgate stops: the person started it, so it stays
//   any, marked        → same, unmarked      a Snowgate joins and no live one is listed: the mark
//                                            is from one that crashed, and a daemon running now
//                                            may be the person's, so Snowgate must not stop it
//
// Each Snowgate lists itself as one file named after its process id. A file
// whose process is gone (a crash, a closed window) is ignored and removed.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const STARTED_MARK = "daemon-started-by-snowgate";
const ENTRY = /^(\d+)-[a-z0-9]+$/;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists, but belongs to another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class GortexUsers {
  readonly #usersDir: string;
  readonly #mark: string;
  // The process id alone is not enough: tests run two Snowgates in one process.
  readonly #entry = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;

  constructor(dir: string) {
    this.#usersDir = path.join(dir, "users");
    this.#mark = path.join(dir, STARTED_MARK);
  }

  join(): void {
    fs.mkdirSync(this.#usersDir, { recursive: true });
    if (!this.#othersAlive()) fs.rmSync(this.#mark, { force: true });
    fs.writeFileSync(path.join(this.#usersDir, this.#entry), "");
  }

  markStarted(): void {
    fs.writeFileSync(this.#mark, "");
  }

  // Leaves the list. Returns true when this was the last live Snowgate and a
  // Snowgate started the daemon, so the caller must stop it; the mark is then
  // removed, so only one Snowgate stops it.
  leave(): boolean {
    fs.rmSync(path.join(this.#usersDir, this.#entry), { force: true });
    if (this.#othersAlive()) return false;
    if (!fs.existsSync(this.#mark)) return false;
    fs.rmSync(this.#mark, { force: true });
    return true;
  }

  #othersAlive(): boolean {
    if (!fs.existsSync(this.#usersDir)) return false;
    let alive = false;
    for (const name of fs.readdirSync(this.#usersDir)) {
      const pid = ENTRY.exec(name)?.[1];
      if (pid !== undefined && isAlive(Number(pid))) alive = true;
      else fs.rmSync(path.join(this.#usersDir, name), { force: true });
    }
    return alive;
  }
}
