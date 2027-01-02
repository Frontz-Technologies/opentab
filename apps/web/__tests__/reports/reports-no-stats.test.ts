import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { asApp } from "../books/writer-fixtures";
import { BOUND_MS, SEED_FIGURES, seedImport, timeReaders } from "./import-seed";
import { createOrg } from "./seed-business";

// A fresh bulk import: every reader still answers in time on 1,000 documents,
// whatever statistics the planner holds. Three starting points, each in its own
// database: no ANALYZE at all, ANALYZE while the tables were empty, and ANALYZE
// while another organisation held only three rows.
// The same run on real PostgreSQL: reports-no-stats.pg.test.ts.

const ANALYZE = sql`VACUUM ANALYZE document, document_line, document_line_tax, document_link`;

/** The bound and the hand-calculated figures of the seed, once per starting point. */
async function expectWithinBound(db: TestDatabase, orgId: string) {
  const { timings, results } = await asApp(db, orgId, (tx) =>
    timeReaders(orgId, tx),
  );
  expect(results.revenue).toEqual(SEED_FIGURES.revenue);
  expect(results.expenseTotal).toEqual(SEED_FIGURES.expenseTotal);
  expect(results.outstanding).toMatchObject({
    total: SEED_FIGURES.owed.total,
    count: SEED_FIGURES.owed.count,
  });
  // 360 counted invoices and 160 counted credits, 100.00 net and 24.00 VAT each.
  expect(results.outputVat).toEqual([
    { rate: 24, label: "24%", taxableBase: 20000, vatAmount: 4800 },
  ]);
  expect(
    Math.max(...Object.values(timings)),
    JSON.stringify(timings),
  ).toBeLessThan(BOUND_MS);
}

describe("readers on a fresh import without table statistics", () => {
  let db: TestDatabase;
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
    await expectWithinBound(db, mine);
  }, 300_000);

  it("the other organisation reads nothing of it", async () => {
    const { results } = await asApp(db, other, (tx) => timeReaders(other, tx));
    expect(results.revenue).toEqual({ total: 0, count: 0 });
    expect(results.outstanding).toMatchObject({ total: 0, count: 0 });
  }, 60_000);
});

describe("readers with statistics taken while the tables were empty", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let mine: string;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const a = await createOrg(db, "nostats-empty-a", true);
    mine = a.orgId;
    await db.execute(ANALYZE);
    await seedImport(db, mine, a.contactIds[0]);
  }, 120_000);
  afterAll(async () => teardown());

  it("answers within the bound and gives the hand-calculated figures", async () => {
    await expectWithinBound(db, mine);
  }, 300_000);
});

describe("readers with statistics taken while another organisation held three rows", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let mine: string;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const a = await createOrg(db, "nostats-other-a", true);
    const b = await createOrg(db, "nostats-other-b", true);
    mine = a.orgId;
    await seedImport(db, b.orgId, b.contactIds[0]);
    // Leave three documents of the other organisation with their rows, so the
    // statistics say the line tables hold almost nothing when the seed lands.
    const keep = sql`SELECT id FROM document WHERE org_id = ${b.orgId} ORDER BY id LIMIT 3`;
    await db.execute(
      sql`DELETE FROM document_line_tax WHERE org_id = ${b.orgId} AND document_id NOT IN (${keep})`,
    );
    await db.execute(
      sql`DELETE FROM document_line WHERE org_id = ${b.orgId} AND document_id NOT IN (${keep})`,
    );
    await db.execute(ANALYZE);
    await seedImport(db, mine, a.contactIds[0]);
  }, 120_000);
  afterAll(async () => teardown());

  it("answers within the bound and gives the hand-calculated figures", async () => {
    await expectWithinBound(db, mine);
  }, 300_000);
});
