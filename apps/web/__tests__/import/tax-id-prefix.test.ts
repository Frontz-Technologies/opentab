import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { normalizeTaxId, taxIdSql } from "@/lib/documents";

// The own-country prefix goes before a letter too (ESB12345678, ATU12345678),
// in code and in its SQL twin.
describe("own-country prefix before a letter", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it.each([
    ["ESB12345678", "ES", "B12345678"],
    ["es b-12345678", "ES", "B12345678"],
    ["B12345678", "ES", "B12345678"],
    ["ATU12345678", "AT", "U12345678"],
    ["U12345678", "AT", "U12345678"],
    ["ESPOSITO", "ES", "ESPOSITO"],
    ["ESB12345678", "AT", "ESB12345678"],
  ])("%s for org country %s is %s", async (raw, country, expected) => {
    expect(normalizeTaxId(raw, country)).toBe(expected);
    const result = (await db.execute(
      sql`select ${taxIdSql(sql`${raw}::text`, country)} as v`,
    )) as unknown as { v: string }[] | { rows: { v: string }[] };
    const rows = Array.isArray(result) ? result : result.rows;
    expect(rows[0].v).toBe(expected);
  });
});
