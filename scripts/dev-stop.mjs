#!/usr/bin/env node
// Stops this checkout's own dev processes (`next dev`, `next start` and the
// worker) and nothing else: other checkouts and unrelated processes are left
// alone. Matching lives in scripts/dev-stop-lib.mjs.
//
// Usage: pnpm dev:stop

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findDevPids, parsePs } from "./dev-stop-lib.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";

function listProcesses() {
  if (isWindows) {
    const script =
      "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }";
    const out = execFileSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    return parsePs(out);
  }
  return parsePs(execFileSync("ps", ["-eo", "pid,args"], { encoding: "utf8" }));
}

function stop(pid) {
  if (isWindows) {
    // /T also ends children, such as next-server under next dev.
    execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    process.kill(pid, "SIGTERM");
  }
}

const processes = listProcesses();
const pids = findDevPids(processes, repoRoot, [process.pid, process.ppid]);

if (pids.length === 0) {
  console.log(`No dev processes running for ${repoRoot}`);
} else {
  for (const pid of pids) {
    const args = processes.find((p) => p.pid === pid)?.args ?? "";
    try {
      stop(pid);
      console.log(`Stopped ${pid}: ${args.slice(0, 120)}`);
    } catch {
      // Already gone, for example as a child of an earlier kill.
      console.log(`Skipped ${pid}: already exited`);
    }
  }
}
