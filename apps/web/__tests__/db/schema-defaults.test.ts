// AC-7: no column default names a currency or a country.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";

let db: TestDatabase;
let teardown: () => Promise<void>;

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
  it("no table carries one", async () => {
    expect(await tablesWithDefault()).toEqual([]);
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

describe("timestamps", () => {
  it("every one has a time zone", async () => {
    const res = await db.execute(
      sql`select table_name, column_name from information_schema.columns where table_schema = 'public' and data_type = 'timestamp without time zone'`,
    );
    expect(res.rows).toEqual([]);
  });
});
