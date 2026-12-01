// Pure process matching for scripts/dev-stop.mjs. No process is listed or
// killed here, so it is unit tested in apps/web/__tests__/dev-stop-lib.test.ts.

// `next dev` / `next start` (the bin or its .cmd shim) and the job worker.
const NEXT_RE = /(?:^|[\s\\/"'])next(?:\.cmd)?["']?\s+(?:dev|start)(?:\s|$)/;
const WORKER_RE = /(?:^|[\s\\/"'])worker\.ts(?:\s|$|["'])/;

// Paths compare with forward slashes and no case: Windows reports either.
function normalize(value) {
  return value.replace(/\\/g, "/").toLowerCase();
}

// True when `args` mentions this checkout, not a sibling such as
// `<repo>-other` and not a worktree nested under `<repo>/.claude/worktrees/`
// (those are separate checkouts that happen to share the path prefix).
function mentionsRepo(args, repoPath) {
  const text = normalize(args);
  const repo = normalize(repoPath).replace(/\/+$/, "");
  let from = 0;
  for (;;) {
    const at = text.indexOf(repo, from);
    if (at === -1) return false;
    const rest = text.slice(at + repo.length);
    const boundary = rest === "" || /^[/\s"']/.test(rest);
    if (boundary && !rest.startsWith("/.claude/worktrees/")) return true;
    from = at + 1;
  }
}

/**
 * Pids of this checkout's dev processes: `next dev`, `next start` and the
 * worker. `processes` is `[{ pid, args }]`; `skipPids` are never returned
 * (pass the current process and its parents).
 */
export function findDevPids(processes, repoPath, skipPids = []) {
  const skip = new Set(skipPids);
  return processes
    .filter(
      ({ pid, args }) =>
        !skip.has(pid) &&
        (NEXT_RE.test(args) || WORKER_RE.test(args)) &&
        mentionsRepo(args, repoPath),
    )
    .map(({ pid }) => pid);
}

/** Parses `ps -eo pid,args` output into `[{ pid, args }]`. */
export function parsePs(output) {
  const out = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), args: m[2] });
  }
  return out;
}
