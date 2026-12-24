// AC-7: no column default of the new core tables names a currency or a country.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";

let db: TestDatabase;
let teardown: () => Promise<void>;

// credit_note, expense, invoice and quote leave this list when #817 F3 drops the tables.
// organisation stays a table: its currency and country defaults go in a separate change that
// takes it off this list. Shrink only: a table that is gone or has no such default must leave
// this list, and a table that is not listed may not carry one.
const LEGACY_TABLES = [
  "credit_note",
  "expense",
  "invoice",
  "organisation",
  "quote",
];

const DEFAULTS_SQL = `select distinct table_name from information_schema.columns
  where table_schema = 'public' and (column_default ilike '%EUR%' or column_default ilike '%''GR''%')`;

async function tablesWithDefault(): Promise<string[]> {
  const res = await db.execute(sql.raw(DEFAULTS_SQL));
  return res.rows.map((r) => r.table_name as string).sort();
}

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});

afterAll(async () => {
  await teardown();
});

describe("no EUR or GR column default", () => {
  it("only legacy tables carry one", async () => {
    const outside = (await tablesWithDefault()).filter(
      (t) => !LEGACY_TABLES.includes(t),
    );
    expect(outside).toEqual([]);
  });

  it("every legacy table still exists and still has one", async () => {
    const withDefault = await tablesWithDefault();
    const stale = LEGACY_TABLES.filter((t) => !withDefault.includes(t));
    expect(stale, "remove it from LEGACY_TABLES").toEqual([]);
  });

  it("the check sees a default on a new table", async () => {
    await db.execute(sql.raw("create table tmp_cur (c text default 'EUR')"));
    try {
      expect(await tablesWithDefault()).toContain("tmp_cur");
    } finally {
      await db.execute(sql.raw("drop table tmp_cur"));
    }
  });
});
