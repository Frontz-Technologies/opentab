import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import pkg from "../package.json";

// Vitest stubs `server-only`, so only a real tsx process, started with the
// flags of the `worker` script, shows whether the worker can load a
// server-only module such as the mailbox.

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
    const run = spawnSync(
      process.execPath,
      [tsxCli, ...workerFlags(), "__tests__/fixtures/worker-imports.ts"],
      {
        cwd: webRoot,
        encoding: "utf8",
        timeout: 90_000,
        env: {
          ...process.env,
          // The image runs the production builds of the libraries; the
          // development ones load differently.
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

  // The commands in docs/backup-restore.md and the backup QA run
  // `pnpm exec tsx scripts/<name>.ts` with no `react-server` condition, so
  // nothing they load may reach a `server-only` module.
  const scripts = readdirSync(path.join(webRoot, "scripts")).filter((f) =>
    f.endsWith(".ts"),
  );
  it.each(scripts)(
    "scripts/%s starts under plain tsx without a server-only error",
    (script) => {
      const run = spawnSync(process.execPath, [tsxCli, `scripts/${script}`], {
        cwd: webRoot,
        encoding: "utf8",
        // A script that reaches for Redis or the database may run until the
        // timeout; the import error would show well before it.
        timeout: 25_000,
        env: {
          ...process.env,
          DATABASE_URL: "postgres://u:p@127.0.0.1:1/none",
          REDIS_URL: "redis://127.0.0.1:1",
          ENCRYPTION_KEY: "ab".repeat(32),
        },
      });
      const output = `${run.stdout}${run.stderr}`;
      expect(output).not.toContain("server-only");
      expect(output).not.toContain("cannot be imported from a Client");
    },
    60_000,
  );

  it("the auth server loads under plain tsx, as the backup QA seed does", () => {
    const run = spawnSync(
      process.execPath,
      [
        tsxCli,
        "-e",
        "import('./lib/auth-server.ts').then(() => console.log('auth-ok'))",
      ],
      {
        cwd: webRoot,
        encoding: "utf8",
        timeout: 90_000,
        env: {
          ...process.env,
          DATABASE_URL: "postgres://u:p@127.0.0.1:1/none",
          REDIS_URL: "redis://127.0.0.1:1",
          ENCRYPTION_KEY: "ab".repeat(32),
          BETTER_AUTH_SECRET: "x".repeat(40),
          NEXT_PUBLIC_APP_URL: "http://test:3000",
        },
      },
    );
    expect(`${run.stdout}${run.stderr}`).not.toContain("cannot be imported");
    expect(run.stdout).toContain("auth-ok");
  }, 120_000);
});
