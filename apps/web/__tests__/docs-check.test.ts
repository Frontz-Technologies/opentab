import { describe, expect, it } from "vitest";
import {
  extractNames,
  routeMatches,
} from "../../../scripts/docs-check-lib.mjs";

// The pure parts of scripts/docs-check.mjs: what the docs name, and whether a
// documented route exists. The git-backed checks run in CI as their own step.

const ROUTE_FILES = [
  "apps/web/app/(app)/invoices/page.tsx",
  "apps/web/app/(app)/invoices/[id]/page.tsx",
  "apps/web/app/api/healthz/route.ts",
  "apps/web/app/api/auth/[...all]/route.ts",
];

describe("extractNames", () => {
  it("extracts a pnpm script name", () => {
    expect(extractNames("`pnpm db:migrate`").commands).toEqual(["db:migrate"]);
  });

  it("skips the --filter flag and its value", () => {
    expect(extractNames("`pnpm --filter @opentab/web test`").commands).toEqual([
      "test",
    ]);
  });

  it("ignores pnpm built-ins", () => {
    expect(extractNames("`pnpm install`").commands).toEqual([]);
  });

  it("resolves `pnpm run <script>`", () => {
    expect(extractNames("`pnpm run lint:count`").commands).toEqual([
      "lint:count",
    ]);
  });

  it("extracts env vars from fenced blocks", () => {
    expect(extractNames("```\nDATABASE_URL=postgres://x\n```").envVars).toEqual(
      ["DATABASE_URL"],
    );
  });

  it("extracts env vars from inline spans", () => {
    expect(extractNames("`REDIS_URL`").envVars).toEqual(["REDIS_URL"]);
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

  it("ignores filesystem paths and files", () => {
    expect(extractNames("`/home/x`").routes).toEqual([]);
    expect(extractNames("`/app/data`").routes).toEqual([]);
    expect(extractNames("`/foo.png`").routes).toEqual([]);
  });

  it("de-duplicates repeated names", () => {
    const names = extractNames(
      "`pnpm test` and `pnpm test`\n\n`/invoices` and `/invoices`",
    );
    expect(names.commands).toEqual(["test"]);
    expect(names.routes).toEqual(["/invoices"]);
  });
});

describe("routeMatches", () => {
  it("matches pages, dynamic segments, handlers and catch-alls", () => {
    for (const route of [
      "/invoices",
      "/invoices/abc",
      "/api/healthz",
      "/api/auth/sign-out",
    ]) {
      expect(routeMatches(route, ROUTE_FILES)).toBe(true);
    }
  });

  it("rejects unknown routes", () => {
    expect(routeMatches("/nope", ROUTE_FILES)).toBe(false);
    expect(routeMatches("/api/missing", ROUTE_FILES)).toBe(false);
  });
});
