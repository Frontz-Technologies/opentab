import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  createTestDb,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";

// A database right after a bulk import has no table statistics yet. The
// planner then guesses one row per table, and a join that cannot use the
// (contact_id, scheme) key reads every VAT row once per contact.

let db: TestDatabase;
let teardown: () => Promise<void>;

describe("contacts joined to their VAT row, before the first ANALYZE", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const [org] = await db
      .insert(organisations)
      .values(testOrg({ name: "O", slug: "no-stats", countryCode: "GR" }))
      .returning();
    await db.execute(sql`
      insert into contact (org_id, display_name, type, country_code)
      select ${org.id}, 'c' || g, 'client', 'GR' from generate_series(1, 20000) g`);
    await db.execute(sql`
      insert into contact_identifier (org_id, contact_id, scheme, value, country_code)
      select org_id, id, 'vat', lpad(row_number() over ()::text, 9, '0'), 'GR'
      from contact`);
  }, 120_000);
  afterAll(async () => teardown());

  it("reads 20,000 contacts in under 2 seconds", async () => {
    const started = Date.now();
    const rows = await selectContactsWithVat(db, "GR").then((r) =>
      r.map(withVatNumber),
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(rows).toHaveLength(20000);
    // The organisation is Greek: its own country has no prefix.
    expect(rows.every((r) => /^\d{9}$/.test(r.vatNumber ?? ""))).toBe(true);
  }, 60_000);
});
