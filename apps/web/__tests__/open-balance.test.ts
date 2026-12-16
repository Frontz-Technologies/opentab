import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { eq, getTableColumns, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  INVOICE_STATUS,
  CREDIT_NOTE_STATUS,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";
import {
  getOutstanding,
  getOutstandingAgeing,
  listOutstandingInvoices,
} from "../lib/reports/queries";
import { openBalance } from "../lib/reports";
import { isInvoiceOverdue } from "@opentab/db/schema";
import { overdueWhere } from "../app/(app)/invoices/overdue-where";

// Open balance = stored balance minus published and sent credit notes of the
// same invoice, org and currency, never below zero. Computed on read.
describe("open balance after credit notes", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let contactId: string;
  let n = 0;
  const TODAY = "2026-12-10";

  async function seedInvoice(
    values: Partial<typeof invoices.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(invoices)
      .values({
        orgId,
        contactId,
        contactName: "Client",
        invoiceNumber: `INV-${++n}`,
        issueDate: "2026-11-01",
        dueDate: "2026-11-15",
        status: INVOICE_STATUS.SENT,
        total: "1000.00",
        balance: "1000.00",
        ...values,
      })
      .returning();
    return row;
  }

  async function seedCredit(
    invoiceId: string,
    total: string,
    values: Partial<typeof creditNotes.$inferInsert> = {},
  ) {
    await db.insert(creditNotes).values({
      orgId,
      contactId,
      invoiceId,
      contactName: "Client",
      creditNoteNumber: `CN-${++n}`,
      issueDate: "2026-11-20",
      status: CREDIT_NOTE_STATUS.PUBLISHED,
      subtotal: total,
      taxAmount: "0.00",
      total,
      reason: CREDIT_NOTE_REASON.RETURN,
      ...values,
    });
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    const [org] = await db
      .insert(organisations)
      .values({ name: "Org", slug: `open-bal-${++n}`, countryCode: "GR" })
      .returning();
    orgId = org.id;
    const [other] = await db
      .insert(organisations)
      .values({ name: "Other", slug: `open-bal-other-${n}`, countryCode: "GR" })
      .returning();
    otherOrgId = other.id;
    [{ id: contactId }] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
  });

  it("lowers outstanding, overdue, ageing and the list by the published credit", async () => {
    const inv = await seedInvoice();
    await seedCredit(inv.id, "300.00");
    await seedCredit(inv.id, "100.00", { status: CREDIT_NOTE_STATUS.SENT });
    // drafts and cancelled credit notes do not count
    await seedCredit(inv.id, "50.00", { status: CREDIT_NOTE_STATUS.DRAFT });
    await seedCredit(inv.id, "50.00", { status: CREDIT_NOTE_STATUS.CANCELLED });

    expect(await getOutstanding(orgId, db, { today: TODAY })).toEqual({
      total: 600,
      overdueTotal: 600,
      count: 1,
      overdueCount: 1,
    });
    const ageing = await getOutstandingAgeing(orgId, TODAY, db);
    expect(ageing.find((b) => b.bucket === "overdue_1_30")).toMatchObject({
      total: 600,
      count: 1,
    });
    const list = await listOutstandingInvoices(
      orgId,
      { today: TODAY, filter: "all", limit: 10, offset: 0 },
      db,
    );
    expect(list.rows[0]).toMatchObject({ balance: 600, balanceOriginal: 600 });
  });

  it("drops a fully credited invoice from every figure", async () => {
    const inv = await seedInvoice();
    await seedCredit(inv.id, "1000.00");
    expect(await getOutstanding(orgId, db, { today: TODAY })).toEqual({
      total: 0,
      overdueTotal: 0,
      count: 0,
      overdueCount: 0,
    });
    const list = await listOutstandingInvoices(
      orgId,
      { today: TODAY, filter: "overdue", limit: 10, offset: 0 },
      db,
    );
    expect(list).toEqual({ rows: [], total: 0 });
  });

  it("treats a credit of 1,249.99 on a 1,250.00 invoice as fully credited, no cent left open", async () => {
    const inv = await seedInvoice({ total: "1250.00", balance: "1250.00" });
    await seedCredit(inv.id, "1249.99");
    expect(await getOutstanding(orgId, db, { today: TODAY })).toMatchObject({
      total: 0,
      count: 0,
      overdueCount: 0,
    });
  });

  it("keeps a tiny unpaid invoice with no credit notes open", async () => {
    await seedInvoice({ total: "0.05", balance: "0.05" });
    expect(await getOutstanding(orgId, db, { today: TODAY })).toMatchObject({
      total: 0.05,
      count: 1,
      overdueCount: 1,
    });
  });

  it("clamps at zero when the credit is above what is still owed", async () => {
    const inv = await seedInvoice({
      status: INVOICE_STATUS.PARTIAL,
      amountPaid: "700.00",
      balance: "300.00",
    });
    await seedCredit(inv.id, "500.00");
    expect(await getOutstanding(orgId, db)).toMatchObject({
      total: 0,
      count: 0,
    });
  });

  it("converts the open balance of a foreign invoice at its own rate", async () => {
    const inv = await seedInvoice({
      currencyCode: "USD",
      exchangeRate: "0.900000",
    });
    await seedCredit(inv.id, "400.00", { currencyCode: "USD" });
    expect((await getOutstanding(orgId, db)).total).toBeCloseTo(540, 2);
  });

  it("gives the invoice list a balance that clears the overdue chip", async () => {
    const credited = await seedInvoice();
    const open = await seedInvoice();
    await seedCredit(credited.id, "1000.00");
    // The same expression the invoice list page selects as `balance`.
    const rows = await db
      .select({
        ...getTableColumns(invoices),
        balance: sql<string>`${openBalance("invoice")}::numeric(12,2)::text`,
      })
      .from(invoices)
      .where(eq(invoices.orgId, orgId));
    const overdue = (id: string) =>
      isInvoiceOverdue(
        rows.find((r) => r.id === id)!,
        TODAY,
      );
    expect(overdue(credited.id)).toBe(false);
    expect(overdue(open.id)).toBe(true);
  });

  it("ignores credit in another currency and credit of another invoice", async () => {
    const inv = await seedInvoice();
    const mine = await seedInvoice();
    await seedCredit(inv.id, "400.00", { currencyCode: "USD" });
    await seedCredit(mine.id, "400.00");
    const out = await getOutstanding(orgId, db, { today: TODAY });
    expect(out.total).toBe(1600);
    expect(out.count).toBe(2);
  });

  it("does not use credit of another organisation", async () => {
    const inv = await seedInvoice();
    const [oc] = await db
      .insert(contacts)
      .values({ orgId: otherOrgId, displayName: "X" })
      .returning();
    await db.insert(creditNotes).values({
      orgId: otherOrgId,
      contactId: oc.id,
      invoiceId: inv.id,
      contactName: "X",
      issueDate: "2026-11-20",
      status: CREDIT_NOTE_STATUS.PUBLISHED,
      subtotal: "900.00",
      taxAmount: "0.00",
      total: "900.00",
      reason: CREDIT_NOTE_REASON.RETURN,
    });
    expect((await getOutstanding(orgId, db)).total).toBe(1000);
  });

  it("keeps a partly paid invoice at balance minus credit", async () => {
    const inv = await seedInvoice({
      status: INVOICE_STATUS.PARTIAL,
      amountPaid: "400.00",
      balance: "600.00",
    });
    await seedCredit(inv.id, "200.00");
    expect((await getOutstanding(orgId, db)).total).toBe(400);
  });

  it("overdueWhere (invoice list filter) skips a fully credited invoice", async () => {
    const credited = await seedInvoice();
    const open = await seedInvoice();
    await seedCredit(credited.id, "1000.00");
    const rows = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(overdueWhere(orgId, TODAY));
    expect(rows.map((r) => r.id)).toEqual([open.id]);
  });
});
