import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations, contacts } from "@opentab/db/schema";
import { SALE, insertCreditNotes, insertInvoices } from "./helpers/sale-rows";
import { getRevenue } from "../lib/reports/queries";

// Revenue must subtract published+sent credit notes from the same
// period. Cancelled credits and drafts must NOT subtract.
describe("getRevenue", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;

    const [org] = await db
      .insert(organisations)
      .values(
        testOrg({
          name: "Test Org",
          slug: "test-org-revenue-cn",
          countryCode: "GR",
        }),
      )
      .returning();
    orgId = org.id;

    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Test Client" })
      .returning();
    contactId = contact.id;

    // Two SENT invoices totalling 1500
    await insertInvoices(db, [
      {
        orgId,
        contactId,
        status: SALE.SENT,
        number: "INV-0001",
        issueDate: "2026-04-01",
        contactName: "Test Client",
        subtotal: "1000.00",
        taxAmount: "0.00",
        total: "1000.00",
      },
      {
        orgId,
        contactId,
        status: SALE.PAID,
        number: "INV-0002",
        issueDate: "2026-04-15",
        contactName: "Test Client",
        subtotal: "500.00",
        taxAmount: "0.00",
        total: "500.00",
      },
    ]);

    // Only PUBLISHED and SENT credit notes subtract; CANCELLED and DRAFT must
    // not.
    await insertCreditNotes(db, [
      {
        orgId,
        contactId,
        status: SALE.PUBLISHED,
        number: "CN-0001",
        issueDate: "2026-04-10",
        contactName: "Test Client",
        subtotal: "200.00",
        taxAmount: "0.00",
        total: "200.00",
        reason: "return",
      },
      {
        orgId,
        contactId,
        status: SALE.SENT,
        number: "CN-0002",
        issueDate: "2026-04-20",
        contactName: "Test Client",
        subtotal: "100.00",
        taxAmount: "0.00",
        total: "100.00",
        reason: "correction",
      },
      {
        orgId,
        contactId,
        status: SALE.CANCELLED,
        number: "CN-0003",
        issueDate: "2026-04-22",
        contactName: "Test Client",
        subtotal: "999.00",
        taxAmount: "0.00",
        total: "999.00",
        reason: "other",
      },
      {
        orgId,
        contactId,
        status: SALE.DRAFT,
        number: null,
        issueDate: "2026-04-23",
        contactName: "Test Client",
        subtotal: "999.00",
        taxAmount: "0.00",
        total: "999.00",
        reason: "other",
      },
    ]);
  });

  afterAll(async () => {
    await teardown();
  });

  it("subtracts only published+sent credits from gross revenue", async () => {
    const start = new Date("2026-04-01");
    const end = new Date("2026-04-30");

    const result = await getRevenue(orgId, start, end, db);

    expect(result.total).toBe(1200); // 1500 − 200 − 100
    expect(result.count).toBe(2); // count tracks invoices only
  });

  it("returns gross revenue when no credit notes exist in window", async () => {
    const start = new Date("2026-05-01");
    const end = new Date("2026-05-31");

    const result = await getRevenue(orgId, start, end, db);

    expect(result.total).toBe(0);
    expect(result.count).toBe(0);
  });
});
