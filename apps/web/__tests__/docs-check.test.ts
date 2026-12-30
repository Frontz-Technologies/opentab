import { describe, expect, it } from "vitest";
import {
  extractNames,
  routeMatches,
} from "../../../scripts/docs-check-lib.mjs";

// The pure parts of scripts/docs-check.mjs: what the docs name, and whether a
// documented route exists. docs-references.repo.test.ts runs the checks on the real
// docs.

const ROUTE_FILES = [
  "apps/web/app/(app)/invoices/page.tsx",
  "apps/web/app/(app)/invoices/[id]/page.tsx",
  "apps/web/app/api/healthz/route.ts",
  "apps/web/app/api/auth/[...all]/route.ts",
];

describe("extractNames", () => {
  it("extracts a pnpm script name", () => {
    expect(extractNames("`pnpm db:migrate`").commands).toEqual([
      { script: "db:migrate", filter: null },
    ]);
  });

  it("skips the --filter flag and its value", () => {
    expect(extractNames("`pnpm --filter @opentab/web test`").commands).toEqual([
      { script: "test", filter: "@opentab/web" },
    ]);
  });

  it("reads the filter from -F and --filter=", () => {
    expect(extractNames("`pnpm -F web test`").commands).toEqual([
      { script: "test", filter: "web" },
    ]);
    expect(extractNames("`pnpm --filter=web test`").commands).toEqual([
      { script: "test", filter: "web" },
    ]);
  });

  it("keeps the same script with and without a filter", () => {
    expect(extractNames("`pnpm test` and `pnpm -F web test`").commands).toEqual(
      [
        { script: "test", filter: null },
        { script: "test", filter: "web" },
      ],
    );
  });

  it("ignores pnpm built-ins", () => {
    expect(extractNames("`pnpm install`").commands).toEqual([]);
  });

  it("resolves `pnpm run <script>`", () => {
    expect(extractNames("`pnpm run lint:count`").commands).toEqual([
      { script: "lint:count", filter: null },
    ]);
  });

  it("extracts env vars from fenced blocks", () => {
    expect(extractNames("```\nDATABASE_URL=postgres://x\n```").envVars).toEqual(
      ["DATABASE_URL"],
    );
  });

  it("extracts env vars from repeated -e flags", () => {
    expect(
      extractNames(
        "```\ndocker run -e RESTIC_PASSWORD_FILE=/x \\\n  -e BACKUP_AGE_IDENTITY_FILE=/y\n```",
      ).envVars,
    ).toEqual(["RESTIC_PASSWORD_FILE", "BACKUP_AGE_IDENTITY_FILE"]);
  });

  it("extracts env vars from comments and yaml keys", () => {
    expect(
      extractNames("```\n# SMTP_HOST=smtp.example.com\n```").envVars,
    ).toEqual(["SMTP_HOST"]);
    expect(
      extractNames("```\nenvironment:\n  APP_URL: http://x\n```").envVars,
    ).toEqual(["APP_URL"]);
  });

  it("ignores shell expansions in fenced blocks", () => {
    expect(
      extractNames('```\n-v "$RECOVERY_SCRATCH:/tmp"\n${OTHER_VAR}\n```')
        .envVars,
    ).toEqual([]);
  });

  it("keeps a bare name apart from a variable the doc sets", () => {
    const bare = extractNames("`GLOBAL_TABLES`");
    expect(bare.envNames).toEqual(["GLOBAL_TABLES"]);
    expect(bare.envVars).toEqual([]);
    expect(extractNames("```\nGLOBAL_TABLES=1\n```").envVars).toEqual([
      "GLOBAL_TABLES",
    ]);
    expect(extractNames("`REDIS_URL=redis://x`").envVars).toEqual([
      "REDIS_URL",
    ]);
  });

  it("extracts env vars from member expressions", () => {
    expect(extractNames("`process.env.DATABASE_URL`").envVars).toEqual([
      "DATABASE_URL",
    ]);
  });

  it("ignores env vars in prose without backticks", () => {
    expect(extractNames("set REDIS_URL here").envVars).toEqual([]);
  });

  it("ignores names without an underscore", () => {
    expect(extractNames("`NODE`").envVars).toEqual([]);
  });

  it("extracts routes", () => {
    expect(extractNames("`/settings/integrations`").routes).toEqual([
      "/settings/integrations",
    ]);
  });

  it("extracts routes from absolute urls", () => {
    expect(
      extractNames("```\ncurl http://localhost:3000/api/healthz\n```").routes,
    ).toEqual(["/api/healthz"]);
    expect(extractNames("`http://localhost:3000/login`").routes).toEqual([
      "/login",
    ]);
  });

  it("ignores database urls", () => {
    expect(
      extractNames("```\npostgres://u:p@localhost:5432/opentab_dev\n```")
        .routes,
    ).toEqual([]);
  });

  it("ignores filesystem paths and files", () => {
    expect(extractNames("`/home/x`").routes).toEqual([]);
    expect(extractNames("`/app/data`").routes).toEqual([]);
    expect(extractNames("`/foo.png`").routes).toEqual([]);
  });

  it("de-duplicates repeated names", () => {
    const names = extractNames(
      "`pnpm test` and `pnpm test`\n\n`/invoices` and `/invoices`",
    );
    expect(names.commands).toEqual([{ script: "test", filter: null }]);
    expect(names.routes).toEqual(["/invoices"]);
  });
});

describe("routeMatches", () => {
  it("matches pages, dynamic segments, handlers and known auth endpoints", () => {
    for (const route of [
      "/invoices",
      "/invoices/abc",
      "/api/healthz",
      "/api/auth/sign-out",
      "/api/auth/get-session",
      "/api/auth/list-sessions",
    ]) {
      expect(routeMatches(route, ROUTE_FILES)).toBe(true);
    }
  });

  it("rejects unknown routes, and a catch-all does not match anything", () => {
    expect(routeMatches("/nope", ROUTE_FILES)).toBe(false);
    expect(routeMatches("/api/missing", ROUTE_FILES)).toBe(false);
    expect(routeMatches("/api/auth/bogus", ROUTE_FILES)).toBe(false);
  });
});
