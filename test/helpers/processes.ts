// Process lookups for tests, on Unix (pgrep) and Windows (CIM through PowerShell).
import { execFileSync } from "node:child_process";

function windowsProcessIds(filter: string): number[] {
  const out = execFileSync(
    "powershell",
    ["-NoProfile", "-Command", `Get-CimInstance Win32_Process | Where-Object { ${filter} } | ForEach-Object { $_.ProcessId }`],
    { encoding: "utf8" },
  );
  return out.split(/\r?\n/).filter(Boolean).map(Number);
}

function pgrep(args: string[]): number[] {
  try {
    return execFileSync("pgrep", args, { encoding: "utf8" }).split("\n").filter(Boolean).map(Number);
  } catch {
    return []; // pgrep exits 1 when nothing matches
  }
}

export function childProcesses(parentPid: number): number[] {
  return process.platform === "win32" ? windowsProcessIds(`$_.ParentProcessId -eq ${parentPid}`) : pgrep(["-P", String(parentPid)]);
}

// Matches on the command line, so it also finds orphans whose parent is gone.
export function processesWith(text: string): number[] {
  if (process.platform === "win32") {
    const quoted = text.replaceAll("'", "''");
    return windowsProcessIds(`$_.CommandLine -and $_.CommandLine.Contains('${quoted}') -and $_.Name -ne 'powershell.exe'`);
  }
  return pgrep(["-f", text]).filter((pid) => pid !== process.pid);
}
