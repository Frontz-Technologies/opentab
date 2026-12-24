import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { canonicalTaxId } from "@/lib/contacts";
import { normalizeTaxId } from "@/lib/documents";
import { taxIdSql } from "@/lib/documents/tax-id-sql";

// Three readings of one text: canonicalTaxId decides what is readable; the
// TypeScript and SQL normalisations used for matching must agree with it.

const VALUES = [
  "123456789",
  "EL 123456789",
  "gr123456789",
  "DE811111111",
  "ΕΛ123456789",
  "ΒΕ0123456789",
  "Β12345678",
  "ΑΒΓ",
  "ΑΤU12345678",
  "---",
  "n/a",
  "N/A",
  "...",
  "   ",
  "",
  "12.345.678-9",
  "12 345 678",
  "GB123456789",
  "XI123456789",
  "CHE-123.456.789 MWST",
  "12Δ45",
  "12é3456",
  "123456789 ✓",
  "12+3456",
  "βε0123456789",
  "ιι12",
  "abc",
];

let db: TestDatabase;
let teardown: () => Promise<void>;

describe("the readings of a tax ID agree value by value", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  afterAll(async () => teardown());

  it.each([["GR"], ["DE"], [null]])(
    "for an organisation in %s",
    async (org) => {
      for (const value of VALUES) {
        const readable = canonicalTaxId(value, null, org) !== null;
        const ts = normalizeTaxId(value, org);
        const result = await db.execute(
          sql`select ${taxIdSql(sql`${value}::text`, org)} as v`,
        );
        const sqlValue = (result.rows[0] as { v: string | null }).v ?? "";
        expect(ts !== "", `normalizeTaxId reads ${JSON.stringify(value)}`).toBe(
          readable,
        );
        expect(sqlValue, `taxIdSql of ${JSON.stringify(value)}`).toBe(ts);
      }
    },
  );

  it("two unreadable texts never match in SQL", async () => {
    const result = await db.execute(
      sql`select (${taxIdSql(sql`${"---"}::text`, "GR")} = ${taxIdSql(sql`${"..."}::text`, "GR")}) as same`,
    );
    expect((result.rows[0] as { same: boolean | null }).same).not.toBe(true);
  });
});
