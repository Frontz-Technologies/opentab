import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { canonicalTaxId } from "@/lib/contacts";
import { normalizeTaxId } from "@/lib/documents";
import { readableTaxSql } from "@/lib/documents/tax-id-sql";

// Three readings of one text: canonicalTaxId decides what is readable; the
// TypeScript normalisation and the SQL reading used for matching must agree.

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
  "ΑΦΜ: 123456789",
  "AFM 123456789",
  "αφμ 123456789",
  "ΑΦΜ",
  "ΕΛ 123 456 789",
  "ελ123456789",
  "ΕΛ",
  "EL\u200b123456789",
  "12\u2011345\u202f678\u20139",
  "\u3000123456789\ufeff",
  "FRRMRA80A01H501X",
  "ROMJ800101AB1",
  "FRDE123456789",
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
          sql`select ${readableTaxSql(sql`${value}::text`)} as v`,
        );
        const sqlValue = (result.rows[0] as { v: string | null }).v;
        expect(ts !== "", `normalizeTaxId reads ${JSON.stringify(value)}`).toBe(
          readable,
        );
        expect(sqlValue !== null, `SQL reads ${JSON.stringify(value)}`).toBe(
          readable,
        );
      }
    },
  );

  it("the label and the Greek prefix are read, other letters are not", () => {
    expect(canonicalTaxId("ΑΦΜ: 123456789", null, "GR")?.number).toBe(
      "123456789",
    );
    expect(canonicalTaxId("AFM 123456789", "DE", "GR")).toEqual({
      number: "123456789",
      country: "DE",
    });
    expect(canonicalTaxId("ΕΛ 123 456 789", null, null)).toEqual({
      number: "123456789",
      country: "GR",
    });
    expect(canonicalTaxId("ΑΦΜ", null, "GR")).toBeNull();
    expect(canonicalTaxId("ΑΦΜ Δ123", null, "GR")).toBeNull();
  });

  it("long text is unreadable at once, in TypeScript and SQL alike", async () => {
    const long = "1".repeat(100_000);
    const started = Date.now();
    expect(canonicalTaxId(long, null, "GR")).toBeNull();
    expect(canonicalTaxId("A".repeat(100_000) + "-", null, "GR")).toBeNull();
    const result = await db.execute(
      sql`select ${readableTaxSql(sql`${long}::text`)} as v`,
    );
    expect((result.rows[0] as { v: string | null }).v).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(canonicalTaxId("1".repeat(100), null, "GR")).not.toBeNull();
  });

  it("two unreadable texts never match in SQL", async () => {
    const result = await db.execute(
      sql`select (${readableTaxSql(sql`${"---"}::text`)} = ${readableTaxSql(sql`${"..."}::text`)}) as same`,
    );
    expect((result.rows[0] as { same: boolean | null }).same).not.toBe(true);
  });
});
