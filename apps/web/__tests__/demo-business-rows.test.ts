import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contacts } from "@opentab/db/schema";
import { insertInvoices } from "./helpers/sale-rows";
import { hasNoBusinessRows } from "../lib/demo/business-rows";
import { createDraftInvoice, createOrg } from "./books/writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => {
  await teardown();
});

describe("the demo fills an organisation only when it is empty", () => {
  it("an organisation with nothing is empty", async () => {
    expect(await hasNoBusinessRows(db, await createOrg(db))).toBe(true);
  });

  it("a document alone makes it not empty", async () => {
    const orgId = await createOrg(db);
    await createDraftInvoice(db, orgId, {});
    expect(await hasNoBusinessRows(db, orgId)).toBe(false);
  });

  it("an old invoice alone makes it not empty", async () => {
    const orgId = await createOrg(db);
    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    await insertInvoices(db, {
      orgId,
      contactId: contact.id,
      issueDate: "2026-12-01",
      currencyCode: "EUR",
      subtotal: "0",
      taxAmount: "0",
      total: "0",
      contactName: "Client",
      balance: "0",
    });
    expect(await hasNoBusinessRows(db, orgId)).toBe(false);
  });

  it("another organisation's rows do not count", async () => {
    const other = await createOrg(db);
    await createDraftInvoice(db, other, {});
    expect(await hasNoBusinessRows(db, await createOrg(db))).toBe(true);
  });
});
