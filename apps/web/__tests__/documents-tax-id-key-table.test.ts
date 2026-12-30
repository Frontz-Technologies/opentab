import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentTaxIdKey,
  documentTaxIdKeySql,
} from "@/lib/documents/tax-id-key";

// One key per tax ID and country, in TypeScript and in SQL: EL is GR, a prefix
// is never put twice, bare means the organisation's own country, text that
// cannot be read stays as written in TypeScript and is NULL (matches nothing) in SQL.
type Row = [
  org: string | null,
  raw: string,
  country: string | null,
  expected: string,
];
const CASES: Row[] = [
  ["DE", "123456789", "GR", "EL123456789"],
  ["DE", "EL123456789", null, "EL123456789"],
  ["DE", "GR123456789", null, "EL123456789"],
  ["DE", "123456789", null, "123456789"],
  ["DE", "DE123456789", "DE", "123456789"],
  ["DE", "123456789", "DE", "123456789"],
  ["DE", "ATU12345678", "AT", "ATU12345678"],
  ["DE", "U12345678", "AT", "ATU12345678"],
  ["DE", "ESB12345678", "ES", "ESB12345678"],
  ["DE", "B12345678", "ES", "ESB12345678"],
  ["DE", "AB123456789", "FR", "FRAB123456789"],
  ["DE", "FRAB123456789", "FR", "FRAB123456789"],
  ["GR", "123456789", "GR", "123456789"],
  ["GR", "EL123456789", "GR", "123456789"],
  ["GR", "123456789", null, "123456789"],
  ["GR", "123456789", "DE", "DE123456789"],
  ["GR", "DE123456789", null, "DE123456789"],
  ["FR", "FR12345678901", "FR", "12345678901"],
  ["FR", "12345678901", "IT", "IT12345678901"],
  ["FR", "ΕΛ123456789", null, "EL123456789"],
  [null, "123456789", "DE", "DE123456789"],
  [null, "123456789", null, "123456789"],
  ["DE", "GB123456789", null, "GB123456789"],
  ["DE", "CHE-123.456.789 MWST", null, "CHCHE123456789MWST"],
  ["DE", "123456789", "US", "US123456789"],
  ["GR", "US123456789", "US", "US123456789"],
  ["DE", "n/a", null, "n/a"],
  ["DE", "  ", null, ""],
  ["DE", "", null, ""],
];

let db: TestDatabase;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => teardown());

describe("documentTaxIdKey and documentTaxIdKeySql", () => {
  it.each(CASES)("%s | %s | %s", async (org, raw, country, expected) => {
    expect(documentTaxIdKey(raw, country, org)).toBe(expected);
    const r = await db.execute(
      sql`select ${documentTaxIdKeySql(
        sql`${raw}::text`,
        country === null ? null : sql`${country}::text`,
        org,
      )} as v`,
    );
    const v = (r.rows[0] as { v: string | null }).v;
    if (expected === "n/a" || expected === "") expect(v ?? "").toBe("");
    else expect(v).toBe(expected);
  });
});
