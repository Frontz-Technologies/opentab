// Pure process matching for scripts/dev-stop.mjs. No process is listed or
// killed here, so it is unit tested in apps/web/__tests__/dev-stop-lib.test.ts.

const NODE_RE =
  /^(?:"[^"]*\/node(?:\.exe)?"|'[^']*\/node(?:\.exe)?'|(?:\S*\/)?node(?:\.exe)?)\s+/;
const NEXT_RE =
  /^(?:apps\/web\/)?node_modules\/(?:\.pnpm\/[^/\s]+\/node_modules\/)?(?:next\/dist\/bin\/next|\.bin\/next(?:\.cmd)?)["']?\s+(?:dev|start)(?:\s|$)/;
const WORKER_RE =
  /^(?:apps\/web\/)?node_modules\/(?:\.pnpm\/[^/\s]+\/node_modules\/)?(?:tsx\/dist\/cli\.(?:mjs|cjs)|\.bin\/tsx(?:\.cmd)?)["']?\s+["']?(?:\.\/)?worker\.ts["']?(?:\s|$)/;

// Paths compare with forward slashes and no case: Windows reports either.
function normalize(value) {
  return value.replace(/\\/g, "/").toLowerCase();
}

/**
 * Pids of this checkout's dev processes: `next dev`, `next start` and the
 * worker. `processes` is `[{ pid, args }]`; `skipPids` are never returned
 * (pass the current process and its parents).
 */
export function findDevPids(processes, repoPath, skipPids = []) {
  const skip = new Set(skipPids);
  const checkout = `${normalize(repoPath).replace(/\/+$/, "")}/`;
  return processes
    .filter(({ pid, args }) => {
      if (skip.has(pid)) return false;
      const command = normalize(args).trimStart().replace(NODE_RE, "");
      // Check the script path itself. A checkout path mentioned in an
      // unrelated argument does not identify a process we own.
      const entry = command.replace(/^["']/, "");
      if (!entry.startsWith(checkout)) return false;
      // pnpm's shims invoke scripts through node_modules/.bin/../.
      const localEntry = entry.slice(checkout.length).replace("/.bin/../", "/");
      return NEXT_RE.test(localEntry) || WORKER_RE.test(localEntry);
    })
    .map(({ pid }) => pid);
}

/** Parses `ps` output into `[{ pid, args }]`. */
export function parsePs(output) {
  const out = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), args: m[2] });
  }
  return out;
}
