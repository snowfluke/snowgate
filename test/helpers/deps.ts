// The SnowgateDeps a test server needs, with the terminal lines and
// confirmation notices collected for assertions.
import { Confirmations, type ConfirmNotice } from "../../src/snowgate/confirmations.ts";
import type { SnowgateDeps } from "../../src/snowgate/deps.ts";
import { findShell, locateGit } from "../../src/snowgate/shell.ts";

export type TestDeps = { deps: SnowgateDeps; lines: string[]; notices: ConfirmNotice[] };

export function makeDeps(folder: string, opts: { rg?: string; now?: () => number } = {}): TestDeps {
  const lines: string[] = [];
  const notices: ConfirmNotice[] = [];
  const now = opts.now ?? Date.now;
  const deps: SnowgateDeps = {
    folder,
    log: (l) => lines.push(l),
    now,
    rg: opts.rg,
    shell: findShell(process.platform, locateGit()),
    confirmations: new Confirmations({ now, onNotice: (n) => notices.push(n) }),
  };
  return { deps, lines, notices };
}
