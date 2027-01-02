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
    sql`insert into organisation (name, slug, country_code, default_currency, time_zone) values (${slug}, ${slug}, 'CH', 'EUR', 'UTC') returning id`,
  );
  const contactId = await idOf(
    sql`insert into contact (org_id, display_name) values (${orgId}, 'C') returning id`,
  );
  const documentId = await idOf(
    sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, number, number_key) values ('computed', ${orgId}, 'invoice', 'sale', 'manual', 'opentab', 'issued', ${contactId}, '2026-01-01', 'EUR', 1, '380', 'INV-1', 'INV-1') returning id`,
  );
  const fileId = await idOf(
    sql`insert into file (org_id, storage_key, sha256, mime_type, size, original_name) values (${orgId}, ${`k/${slug}`}, ${"0".repeat(64)}, 'application/pdf', 1, 'a.pdf') returning id`,
  );
  await db.execute(
    sql`insert into document_attachment (org_id, document_id, file_id, provenance) values (${orgId}, ${documentId}, ${fileId}, 'manual')`,
  );
  const itemId = await idOf(
    sql`insert into inbox_item (org_id, kind, source, direction, status, document_id, file_id) values (${orgId}, 'invoice', 'mydata_received', 'sale', 2, ${documentId}, ${fileId}) returning id`,
  );
  return { orgId, documentId, itemId, fileId };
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

  it("an organisation with 10,000 flags is deleted in seconds", async () => {
    const { orgId } = await seed("many");
    await db.execute(
      sql`insert into inbox_item (org_id, kind, source, direction, external_ref) select ${orgId}, 'bill', 'mydata_received', 'purchase', 'M' || n from generate_series(1, 10000) n`,
    );
    await db.execute(
      sql`insert into document_flag (org_id, kind, inbox_item_id) select org_id, 'possible_duplicate', id from inbox_item where org_id = ${orgId}`,
    );
    const started = Date.now();
    await db.execute(sql`delete from organisation where id = ${orgId}`);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe("an inbox item and its file", () => {
  it("a file that an item points at cannot be deleted", async () => {
    const { documentId, fileId } = await seed("held");
    await db.execute(
      sql`delete from document_attachment where document_id = ${documentId}`,
    );
    await expect(
      db.execute(sql`delete from file where id = ${fileId}`),
    ).rejects.toMatchObject({
      cause: { message: expect.stringContaining("inbox_item_file_fk") },
    });
  });
});

describe("an inbox item's kind and status", () => {
  let orgId: string;
  let documentId: string;
  beforeAll(async () => {
    ({ orgId, documentId } = await seed("checks"));
  });

  const insert = (row: {
    kind?: string;
    direction?: string;
    status?: number;
    onDocument?: boolean;
    isReceipt?: boolean;
  }) =>
    db.execute(
      sql`insert into inbox_item (org_id, kind, source, direction, status, document_id, is_receipt) values (${orgId}, ${row.kind ?? "bill"}, 'mydata_received', ${row.direction ?? "purchase"}, ${row.status ?? 1}, ${row.onDocument ? documentId : null}, ${row.isReceipt ?? false})`,
    );

  it.each([
    ["kind", { kind: "invoice" }],
    ["kind", { kind: "credit_note" }],
    ["kind", { kind: "bill", direction: "sale" }],
    ["kind", { kind: "supplier_credit", direction: "sale" }],
    ["kind", { kind: "receipt" }],
    ["status", { status: 4 }],
    ["status", { status: 1, onDocument: true }],
    ["status", { status: 2 }],
    ["receipt", { kind: "supplier_credit", isReceipt: true }],
    ["receipt", { kind: "credit_note", direction: "sale", isReceipt: true }],
  ])("is refused by the %s check: %j", async (check, row) => {
    await expect(insert(row)).rejects.toMatchObject({
      cause: {
        message: expect.stringContaining(`inbox_item_${check}_check`),
      },
    });
  });

  it.each([
    { status: 2, onDocument: true },
    { status: 3, onDocument: true },
    { status: 3 },
    { isReceipt: true },
    { kind: "invoice", direction: "sale", isReceipt: true },
  ])("is accepted: %j", async (row) => {
    await expect(insert(row)).resolves.toBeDefined();
  });
});
