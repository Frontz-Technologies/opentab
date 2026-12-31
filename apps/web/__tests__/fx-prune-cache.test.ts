import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { asRole, createTestDb, resetRole } from "@opentab/db/test-utils";
import { fxRateCache, documents } from "@opentab/db/schema";
import { runPruneCache } from "../lib/fx";

describe("runPruneCache", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    await db.delete(fxRateCache);
  });

  it("deletes only fx_rate_cache rows older than the cutoff", async () => {
    const today = new Date();
    const old = new Date(today.getTime() - 100 * 86_400_000);
    const recent = new Date(today.getTime() - 30 * 86_400_000);

    await db.insert(fxRateCache).values([
      {
        date: old.toISOString().slice(0, 10),
        fromCurrency: "EUR",
        toCurrency: "USD",
        rate: "1.080000000",
        source: "test",
      },
      {
        date: recent.toISOString().slice(0, 10),
        fromCurrency: "EUR",
        toCurrency: "USD",
        rate: "1.090000000",
        source: "test",
      },
    ]);

    await runPruneCache(90, db);

    const remaining = await db.select().from(fxRateCache);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].date).toBe(recent.toISOString().slice(0, 10));
  });

  it("does not touch other tables (sentinel safety)", async () => {
    const before = await db.select({ id: documents.id }).from(documents);
    await runPruneCache(90, db);
    const after = await db.select({ id: documents.id }).from(documents);
    expect(after.length).toBe(before.length);
  });

  it("runs as opentab_app: the rate cache needs no system role", async () => {
    await db.insert(fxRateCache).values({
      date: "2000-01-01",
      fromCurrency: "EUR",
      toCurrency: "USD",
      rate: "1.000000000",
      source: "test",
    });
    await asRole(db, "opentab_app");
    try {
      await runPruneCache(90, db);
    } finally {
      await resetRole(db);
    }
    expect(await db.select().from(fxRateCache)).toHaveLength(0);
  });
});
