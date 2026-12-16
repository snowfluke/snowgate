// What every Snowgate tool may use. The CLI creates these once, so state such
// as background processes and commands waiting for approval outlives each MCP request
// (Gemini opens a new session for every chat turn).
import type { CommandApprovals } from "./commandApprovals.ts";
import type { ContextStore } from "./context/store.ts";
import type { ProcessManager } from "./processes.ts";
import type { Gortex } from "./gortex.ts";
import type { ReadBudget } from "./readBudget.ts";
import type { RepeatWrites } from "./repeatWrites.ts";
import type { ShellInfo } from "./shell.ts";

export type SnowgateDeps = {
  folder: string;
  log: (line: string) => void;
  now: () => number;
  // ripgrep, when it is on PATH; grep falls back to a JS search without it.
  rg: string | undefined;
  shell: ShellInfo;
  approvals: CommandApprovals;
  processes: ProcessManager;
  context: ContextStore;
  budget: ReadBudget;
  writes: RepeatWrites;
  gortex: Gortex;
};
