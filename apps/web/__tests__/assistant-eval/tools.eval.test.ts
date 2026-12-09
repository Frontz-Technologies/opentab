import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getOutstanding, getRevenue } from "@/lib/reports";
import { runCatalogueTool, todayInZone } from "@/lib/tool-catalogue";
import {
  setupToolDb,
  ctxFor,
  ORG_A,
  ORG_B,
  type TestDb,
} from "../helpers/tool-catalogue-db";
import { seedGreekFreelancer } from "./fixtures/greek-freelancer";
import { seedPartialPayments } from "./fixtures/partial-payments";

type Golden = {
  tool: string;
  fixture: string;
  input: Record<string, unknown>;
  now: string;
  timeZone: string;
  expect: Record<string, unknown>;
};

const ORG_OF_FIXTURE: Record<string, string> = {
  "greek-freelancer": ORG_A,
  "partial-payments": ORG_B,
};

// Keys every golden of a tool must carry, so a golden cannot be emptied to
// make a test pass. Dotted paths reach into nested objects.
const HEADLINE_FIELDS: Record<string, string[]> = {
  get_revenue_summary: ["total", "invoiceCount", "comparison.total"],
  list_top_clients: ["total", "clients", "top1Share"],
  list_unpaid_invoices: ["totals.outstanding", "totals.overdue", "ageing"],
};

const GOLDEN_DIR = join(__dirname, "golden");
const README = readFileSync(join(__dirname, "README.md"), "utf8");

const goldenFiles = readdirSync(GOLDEN_DIR, {
  recursive: true,
  encoding: "utf8",
})
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.replaceAll("\\", "/"))
  .sort();

const load = (file: string): Golden =>
  JSON.parse(readFileSync(join(GOLDEN_DIR, file), "utf8"));

const has = (obj: unknown, path: string) =>
  path
    .split(".")
    .reduce<unknown>(
      (o, k) => (o && typeof o === "object" ? (o as never)[k] : undefined),
      obj,
    ) !== undefined;

const missingHeadlineFields = (g: Pick<Golden, "tool" | "expect">) =>
  (HEADLINE_FIELDS[g.tool] ?? ["<unknown tool>"]).filter(
    (p) => !has(g.expect, p),
  );

describe("assistant evaluation: golden numbers", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    await seedGreekFreelancer(db);
    await seedPartialPayments(db);
  }, 60_000);

  afterAll(async () => {
    await teardown();
  });

  it("has a golden for every tool and fixture it covers", () => {
    for (const tool of Object.keys(HEADLINE_FIELDS)) {
      expect(
        goldenFiles.some((f) => f.includes(`/${tool}.`)),
        tool,
      ).toBe(true);
    }
    expect(new Set(goldenFiles.map((f) => f.split("/")[0]))).toEqual(
      new Set(Object.keys(ORG_OF_FIXTURE)),
    );
  });

  it("README names no golden that is missing", () => {
    const named = README.match(/[a-z-]+\/[a-z_]+\.[a-z0-9-]+\.json/g) ?? [];
    expect(named.filter((f) => !goldenFiles.includes(f))).toEqual([]);
  });

  it("flags a golden that lacks a headline field", () => {
    expect(
      missingHeadlineFields({ tool: "get_revenue_summary", expect: {} }),
    ).toEqual(["total", "invoiceCount", "comparison.total"]);
    expect(
      missingHeadlineFields({
        tool: "get_revenue_summary",
        expect: { total: 0, invoiceCount: 0, comparison: { total: 0 } },
      }),
    ).toEqual([]);
  });

  it.each(goldenFiles)("%s", async (file) => {
    const g = load(file);
    const org = ORG_OF_FIXTURE[g.fixture];
    expect(file.startsWith(`${g.fixture}/${g.tool}.`)).toBe(true);
    expect(missingHeadlineFields(g)).toEqual([]);
    expect(README).toContain(file);

    const ctx = ctxFor(db, org, g.now, g.timeZone);
    const out = (await runCatalogueTool(g.tool, ctx, g.input)) as Record<
      string,
      any
    >;
    expect(out).toMatchObject(g.expect);

    // The report pages call the same queries: they must give the golden
    // number too, so a screen and a golden cannot drift apart.
    const e = g.expect as Record<string, any>;
    if (g.tool === "list_unpaid_invoices") {
      const page = await getOutstanding(org, db as never, {
        today: todayInZone(new Date(g.now), g.timeZone),
      });
      expect(page.total).toBe(e.totals.outstanding);
      expect(page.overdueTotal).toBe(e.totals.overdue);
    } else {
      const page = await getRevenue(
        org,
        new Date(`${out.period.start}T00:00:00Z`),
        new Date(`${out.period.end}T00:00:00Z`),
        db as never,
      );
      expect(page.total).toBe(e.total);
    }
  });
});
