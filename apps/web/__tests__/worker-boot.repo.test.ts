import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import pkg from "../package.json";

// Vitest stubs `server-only`, so only a real tsx process proves the worker can
// load a server-only module such as the mailbox.

const webRoot = path.resolve(__dirname, "..");
const tsxCli = createRequire(path.join(webRoot, "package.json")).resolve(
  "tsx/cli",
);

/** The tsx flags between `tsx` and the entry file in the `worker` script. */
function workerFlags(): string[] {
  const script = (pkg.scripts as Record<string, string>).worker;
  const parts = script.split(/\s+/);
  return parts.slice(parts.indexOf("tsx") + 1, parts.indexOf("./worker.ts"));
}

describe("worker boot", () => {
  it("loads the worker modules and the mailbox the way `pnpm worker` runs them", () => {
    // As in production, where the worker has no login secret. Better Auth is
    // lenient while Vitest's `TEST` is set, so that goes too.
    const env = { ...process.env };
    delete env.BETTER_AUTH_SECRET;
    delete env.TEST;
    const run = spawnSync(
      process.execPath,
      [tsxCli, ...workerFlags(), "__tests__/fixtures/worker-imports.ts"],
      {
        cwd: webRoot,
        encoding: "utf8",
        timeout: 90_000,
        env: {
          ...env,
          NODE_ENV: "production",
          DATABASE_URL: "postgres://u:p@localhost:5432/none",
          REDIS_URL: "redis://localhost:6379",
          ENCRYPTION_KEY: "ab".repeat(32),
        },
      },
    );
    expect(run.stderr).not.toContain("server-only");
    expect(run.stdout).toContain("worker-imports-ok");
    expect(run.status).toBe(0);
  }, 120_000);
});
