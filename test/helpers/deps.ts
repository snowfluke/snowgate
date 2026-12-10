// The SnowgateDeps a test server needs, with the terminal lines and
// confirmation notices collected for assertions.
import { CommandApprovals, type ApprovalNotice } from "../../src/snowgate/commandApprovals.ts";
import type { SnowgateDeps } from "../../src/snowgate/deps.ts";
import { ProcessManager } from "../../src/snowgate/processes.ts";
import { ReadBudget } from "../../src/snowgate/readBudget.ts";
import { ContextStore } from "../../src/snowgate/context/store.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findShell, locateGit } from "../../src/snowgate/shell.ts";

export type TestDeps = { deps: SnowgateDeps; lines: string[]; notices: ApprovalNotice[] };

// contextDir defaults to a new temp folder, so tests never touch ~/.snowgate.
export function makeDeps(folder: string, opts: { rg?: string; now?: () => number; contextDir?: string } = {}): TestDeps {
  const lines: string[] = [];
  const notices: ApprovalNotice[] = [];
  const now = opts.now ?? Date.now;
  const shell = findShell(process.platform, locateGit());
  const deps: SnowgateDeps = {
    folder,
    log: (l) => lines.push(l),
    now,
    rg: opts.rg,
    shell,
    approvals: new CommandApprovals({ now, onNotice: (n) => notices.push(n) }),
    processes: new ProcessManager({ bash: shell.kind === "bash" ? shell.path : "", folder, now }),
    budget: new ReadBudget(now),
    context: ContextStore.load(opts.contextDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "sgw-ctx-")), folder),
  };
  return { deps, lines, notices };
}
