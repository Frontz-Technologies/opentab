import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { asApp } from "../books/writer-fixtures";
import { BOUND_MS, SEED_FIGURES, seedImport, timeReaders } from "./import-seed";
import { createOrg } from "./seed-business";

// A fresh bulk import has no table statistics (nothing ran ANALYZE): every reader
// still answers in time on 1,000 documents. No ANALYZE anywhere in this file.
// The same run on real PostgreSQL: reports-no-stats.pg.test.ts.

describe("readers on a fresh import without table statistics", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let mine: string;
  let other: string;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const a = await createOrg(db, "nostats-a", true);
    const b = await createOrg(db, "nostats-b", true);
    mine = a.orgId;
    other = b.orgId;
    await seedImport(db, mine, a.contactIds[0]);
  }, 120_000);
  afterAll(async () => teardown());

  it("answers within the bound and gives the hand-calculated figures", async () => {
    const { timings, results } = await asApp(db, mine, (tx) =>
      timeReaders(mine, tx),
    );
    expect(results.revenue).toEqual(SEED_FIGURES.revenue);
    expect(results.expenseTotal).toEqual(SEED_FIGURES.expenseTotal);
    expect(results.outstanding).toMatchObject({
      total: SEED_FIGURES.owed.total,
      count: SEED_FIGURES.owed.count,
    });
    expect(
      Math.max(...Object.values(timings)),
      JSON.stringify(timings),
    ).toBeLessThan(BOUND_MS);
  }, 300_000);

  it("the other organisation reads nothing of it", async () => {
    const { results } = await asApp(db, other, (tx) => timeReaders(other, tx));
    expect(results.revenue).toEqual({ total: 0, count: 0 });
    expect(results.outstanding).toMatchObject({ total: 0, count: 0 });
  }, 60_000);
});
