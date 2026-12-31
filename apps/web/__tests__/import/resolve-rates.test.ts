import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// 1 USD = 0.92 EUR; any other currency has no rate. Never a live call.
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async (_d: Date, from: string) => {
    if (from === "USD") return { rate: 0.92 };
    throw new Error("no rate");
  }),
}));

import { resolveRates } from "@/lib/import";

const noRate = (c: string, b: string, d: string) => `${c} ${b} ${d}`;
const ok = (rowNumber: number, currencyCode?: string) => ({
  kind: "ok" as const,
  rowNumber,
  idempotencyKey: "k",
  data: { issueDate: "2026-04-25", currencyCode } as Record<string, unknown>,
});

describe("resolveRates", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values(testOrg({ name: "T", slug: "t-rates", countryCode: "GR" }))
      .returning();
    orgId = org.id;
  });
  afterAll(async () => teardown());

  it("gives a foreign row the mocked rate", async () => {
    const [r] = await resolveRates(
      orgId,
      [ok(2, "USD")],
      [{}],
      "issueDate",
      noRate,
    );
    expect(r).toMatchObject({
      kind: "ok",
      data: { currencyCode: "USD", __exchangeRate: "0.920000" },
    });
  });

  it("gives an empty currency the organisation's, rate 1", async () => {
    const [r] = await resolveRates(
      orgId,
      [ok(2, "")],
      [{}],
      "issueDate",
      noRate,
    );
    expect(r).toMatchObject({
      data: { currencyCode: "EUR", __exchangeRate: "1.000000" },
    });
  });

  it("blocks only the row with no rate, keeping the file values", async () => {
    const out = await resolveRates(
      orgId,
      [ok(2, "EUR"), ok(3, "XYZ")],
      [{ c: "a" }, { c: "b" }],
      "issueDate",
      noRate,
    );
    expect(out[0].kind).toBe("ok");
    expect(out[1]).toMatchObject({ kind: "blocked", raw: { c: "b" } });
  });

  it("gives every row the organisation's currency as its rate base", async () => {
    const out = await resolveRates(
      orgId,
      [ok(2, "USD"), ok(3)],
      [{ c: "a" }, { c: "b" }],
      "issueDate",
      noRate,
    );
    expect(out).toMatchObject([
      { kind: "ok", data: { currencyCode: "USD", __rateBase: "EUR" } },
      { kind: "ok", data: { currencyCode: "EUR", __rateBase: "EUR" } },
    ]);
  });
});
