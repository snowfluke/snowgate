// What every way of starting Snowgate needs for its tools: background
// processes, command approvals, Gortex, memory and the reading budget. Each
// part that must stop at exit adds itself to stops.
import { CommandApprovals, formatApprovalNotice, type ApprovalPlace } from "../snowgate/commandApprovals.ts";
import type { ContextStore } from "../snowgate/context/store.ts";
import type { SnowgateDeps } from "../snowgate/deps.ts";
import { GORTEX, Gortex } from "../snowgate/gortex.ts";
import { GORTEX_USERS_DIR } from "./config.ts";
import { ProcessManager } from "../snowgate/processes.ts";
import { ReadBudget } from "../snowgate/readBudget.ts";
import { RepeatWrites } from "../snowgate/repeatWrites.ts";
import { stopActiveCommands, type ShellInfo } from "../snowgate/shell.ts";
import { findRg } from "../snowgate/tools/search.ts";

export type Stops = Array<() => Promise<void> | void>;

export function terminalLog(line: string): void {
  console.log(`  ${new Date().toTimeString().slice(0, 8)} ${line}`);
}

export function createToolDeps(opts: { folder: string; shell: ShellInfo; context: ContextStore; stops: Stops; approvalPlace: ApprovalPlace }): SnowgateDeps {
  const { folder, shell, stops } = opts;
  const processes = new ProcessManager({ bash: shell.kind === "bash" ? shell.path : "", folder, now: Date.now });
  // Commands and background processes run in their own process groups, so
  // Ctrl+C does not reach them: stop them before the server.
  stops.push(async () => {
    stopActiveCommands();
    await processes.stopAll();
  });
  const approvals = new CommandApprovals({ now: Date.now, onNotice: (n) => console.log(`\n${formatApprovalNotice(n, opts.approvalPlace)}\n`) });
  // Gortex indexes in the background; its tools appear in the next turn after it is ready.
  const gortex = new Gortex(GORTEX, folder, GORTEX_USERS_DIR);
  stops.push(() =>
    gortex.stop().catch((err: unknown) => terminalLog(`The Gortex daemon did not stop (${(err as Error).message}). To stop it, run: gortex daemon stop`)),
  );
  void gortex.start().then((state) => {
    if (state.kind === "ready") terminalLog("Gortex is ready: Gemini can ask the code graph who calls what.");
    else if (state.kind === "off" && state.reason !== "not installed" && state.reason !== "Snowgate stopped") terminalLog(`Gortex is off: ${state.reason}`);
  });
  return { folder, log: terminalLog, now: Date.now, rg: findRg(), shell, approvals, processes, context: opts.context, budget: new ReadBudget(Date.now), writes: new RepeatWrites(Date.now), gortex };
}
