// The SnowgateDeps a test server needs, with the terminal lines and
// confirmation notices collected for assertions.
import { Confirmations, type ConfirmNotice } from "../../src/snowgate/confirmations.ts";
import type { SnowgateDeps } from "../../src/snowgate/deps.ts";
import { ProcessManager } from "../../src/snowgate/processes.ts";
import { findShell, locateGit } from "../../src/snowgate/shell.ts";

export type TestDeps = { deps: SnowgateDeps; lines: string[]; notices: ConfirmNotice[] };

export function makeDeps(folder: string, opts: { rg?: string; now?: () => number } = {}): TestDeps {
  const lines: string[] = [];
  const notices: ConfirmNotice[] = [];
  const now = opts.now ?? Date.now;
  const shell = findShell(process.platform, locateGit());
  const deps: SnowgateDeps = {
    folder,
    log: (l) => lines.push(l),
    now,
    rg: opts.rg,
    shell,
    confirmations: new Confirmations({ now, onNotice: (n) => notices.push(n) }),
    processes: new ProcessManager({ bash: shell.kind === "bash" ? shell.path : "", folder, now }),
  };
  return { deps, lines, notices };
}
