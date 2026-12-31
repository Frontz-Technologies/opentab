import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";

let db: TestDatabase;
let teardown: () => Promise<void>;

async function idOf(query: ReturnType<typeof sql>): Promise<string> {
  return (await db.execute(query)).rows[0]!.id as string;
}

/** An organisation with a file on a document, and an inbox item pointing at that document. */
async function seed(slug: string) {
  const orgId = await idOf(
    sql`insert into organisation (name, slug, country_code, default_currency) values (${slug}, ${slug}, 'CH', 'EUR') returning id`,
  );
  const contactId = await idOf(
    sql`insert into contact (org_id, display_name) values (${orgId}, 'C') returning id`,
  );
  const documentId = await idOf(
    sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'invoice', 'sale', 'manual', 'opentab', 'issued', ${contactId}, '2026-01-01', 'EUR', 1, '380', 'INV-1') returning id`,
  );
  const fileId = await idOf(
    sql`insert into file (org_id, storage_key, sha256, mime_type, size, original_name) values (${orgId}, ${`k/${slug}`}, ${"0".repeat(64)}, 'application/pdf', 1, 'a.pdf') returning id`,
  );
  await db.execute(
    sql`insert into document_attachment (org_id, document_id, file_id, provenance) values (${orgId}, ${documentId}, ${fileId}, 'manual')`,
  );
  const itemId = await idOf(
    sql`insert into inbox_item (org_id, country_code, kind, direction, document_id) values (${orgId}, 'GR', 'invoice', 'sale', ${documentId}) returning id`,
  );
  return { orgId, documentId, itemId };
}

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});

afterAll(async () => {
  await teardown();
});

describe("an inbox item and its document", () => {
  it("a document that an item points at cannot be deleted", async () => {
    const { documentId } = await seed("kept");
    await expect(
      db.execute(sql`delete from document where id = ${documentId}`),
    ).rejects.toMatchObject({
      cause: { message: expect.stringContaining("inbox_item_document_fk") },
    });
  });

  it("an organisation with items, documents and files can be deleted", async () => {
    const { orgId, itemId } = await seed("gone");
    await db.execute(sql`delete from organisation where id = ${orgId}`);
    const left = await db.execute(
      sql`select count(*)::int as n from inbox_item where id = ${itemId}`,
    );
    expect(left.rows[0]!.n).toBe(0);
  });
});
