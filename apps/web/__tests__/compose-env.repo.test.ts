import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The worker reads mail files with AI, so it needs the same extraction
// settings as the app. Read as text: no config imports.
const root = path.resolve(__dirname, "../../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

/** The lines of one top-level service of a compose file. */
function service(file: string, name: string): string {
  const lines = read(file).split(/\r?\n/);
  const start = lines.findIndex((l) => l === `  ${name}:`);
  expect(start).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {2}[\w-]+:\s*$/.test(l));
  return rest.slice(0, end === -1 ? undefined : end).join("\n");
}

// Settings the app reads that production Compose deliberately does not forward.
// A stale entry (now forwarded, or gone from turbo.json) fails too.
const NOT_FORWARDED: Record<string, string> = {
  NEXT_MANUAL_SIG_HANDLE: "development only: stops Next.js taking over signals",
  NEXT_DIST_DIR: "build and e2e only: moves the Next.js output folder",
  NEXT_PUBLIC_APP_URL:
    "build time; the app falls back to APP_URL, which is forwarded",
  MYDATA_SANDBOX_WRITE:
    "development only: writes sandbox myDATA rows to the database",
  OPENTAB_E2E_MOCK_MODEL:
    "test only: turbo-env.repo.test.ts keeps it out of Compose",
  UV_THREADPOOL_SIZE: "set in the images (16); Compose does not override it",
  OPENROUTER_MODEL: "deprecated: read only to warn that it is no longer used",
  UPLOADS_DIR: "local disk storage; production Compose requires an S3 bucket",
  S3_PUBLIC_ENDPOINT:
    "development only: browser-facing address of the local MinIO",
  BACKUP_SET: "backup runner: docker/docker-compose.backup.yml",
  BACKUP_RESTORE_DATABASE_URL: "backup runner: restore drill",
  BACKUP_RESTORE_UPLOADS_DIR: "backup runner: restore drill",
  BACKUP_RESTORE_S3_BUCKET: "backup runner: restore drill",
  BACKUP_AGE_IDENTITY_FILE: "backup runner: restore drill",
  RESTIC_REPOSITORY: "backup runner: docker/docker-compose.backup.yml",
  RESTIC_PASSWORD_FILE: "backup runner: docker/docker-compose.backup.yml",
};

describe("production Compose forwards every setting", () => {
  // Which of the two services reads a variable is not checked: "web or worker".
  const forwarded = new Set(
    ["web", "worker"].flatMap((name) =>
      [
        ...service("docker-compose.yml", name).matchAll(
          /^ {6}([A-Z][A-Z0-9_]*):/gm,
        ),
      ].map((m) => m[1]),
    ),
  );
  const turbo = JSON.parse(read("turbo.json")) as {
    globalPassThroughEnv: string[];
  };

  it("has each turbo.json variable in web or worker, or on the exempt list", () => {
    const missing = turbo.globalPassThroughEnv.filter(
      (name) => !forwarded.has(name) && !(name in NOT_FORWARDED),
    );
    expect(
      missing,
      `Not forwarded by docker-compose.yml: ${missing.join(", ")}. Add "NAME: \${NAME:-}" to the environment of the service that reads it (plus docker/.env.sample), or add NAME with a reason to NOT_FORWARDED.`,
    ).toEqual([]);
  });

  it("keeps no stale entry on the exempt list", () => {
    const stale = Object.keys(NOT_FORWARDED).filter(
      (name) =>
        forwarded.has(name) || !turbo.globalPassThroughEnv.includes(name),
    );
    expect(
      stale,
      `Remove from NOT_FORWARDED (forwarded now, or not in turbo.json): ${stale.join(", ")}`,
    ).toEqual([]);
  });
});

describe("worker environment", () => {
  it("passes the extraction flag and model to the compose worker, as to the web service", () => {
    for (const name of ["web", "worker"]) {
      const block = service("docker-compose.yml", name);
      expect(block, name).toMatch(/^\s+FEATURE_AI_EXTRACTION:/m);
      expect(block, name).toMatch(/^\s+AI_MODEL_EXTRACTION:/m);
    }
  });

  it("passes the AI budget and price list to web and worker, empty meaning unset", () => {
    for (const name of ["web", "worker"]) {
      const block = service("docker-compose.yml", name);
      expect(block, name).toMatch(
        /^\s+AI_MONTHLY_BUDGET_USD: \$\{AI_MONTHLY_BUDGET_USD:-\}$/m,
      );
      expect(block, name).toMatch(
        /^\s+AI_MODEL_PRICES: \$\{AI_MODEL_PRICES:-\}$/m,
      );
    }
  });

  it("passes the demo setting to web and worker", () => {
    for (const name of ["web", "worker"]) {
      expect(service("docker-compose.yml", name), name).toMatch(
        /^\s+DEMO_SAMPLE_DATA_ENABLED: \$\{DEMO_SAMPLE_DATA_ENABLED:-false\}$/m,
      );
    }
  });

  it("does not give the worker the end-to-end mock model switch", () => {
    expect(service("docker-compose.yml", "worker")).not.toContain(
      "OPENTAB_E2E_MOCK_MODEL",
    );
  });

  it("lets turbo pass both variables to `pnpm dev`", () => {
    const turbo = JSON.parse(read("turbo.json")) as {
      globalPassThroughEnv: string[];
    };
    expect(turbo.globalPassThroughEnv).toEqual(
      expect.arrayContaining(["FEATURE_AI_EXTRACTION", "AI_MODEL_EXTRACTION"]),
    );
  });

  it("starts the worker with the condition that lets server-only modules load", () => {
    const pkg = JSON.parse(read("apps/web/package.json")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.worker).toContain("--conditions=react-server");
  });
});

describe("db-sync judges the login that backups use", () => {
  it("gets both logins, so that its warning follows the real setup", () => {
    const sync = service("docker-compose.yml", "db-sync");
    expect(sync).toMatch(/^ {6}SYSTEM_DATABASE_URL:/m);
    expect(sync).toMatch(/^ {6}BACKUP_DATABASE_URL:/m);
  });
});

describe("sending to a tax authority", () => {
  it("T-31 gives the worker every EINVOICING_* setting the web service has, and leaves them off by default", () => {
    const names = (name: string) =>
      [
        ...service("docker-compose.yml", name).matchAll(
          /^ {6}(EINVOICING_[A-Z0-9_]*):\s*(.*)$/gm,
        ),
      ].map((m) => [m[1], m[2]] as const);
    const web = names("web");
    expect(web.length).toBeGreaterThan(0);
    expect(names("worker")).toEqual(web);
    for (const [name, value] of web) {
      expect(value, name).toBe(`\${${name}:-off}`);
    }
  });
});
