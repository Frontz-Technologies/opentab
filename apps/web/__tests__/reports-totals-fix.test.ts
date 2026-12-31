import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations, contacts } from "@opentab/db/schema";
import {
  SALE,
  insertCreditNotes,
  insertInvoices,
  insertSaleLines,
  type SaleStatus,
} from "./helpers/sale-rows";
import {
  getOutputVat,
  getInputVat,
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
} from "@/lib/reports/queries";

const ORG = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const GR_ORG = "55555555-5555-4555-8555-555555555555";
const START = new Date("2026-04-01T00:00:00Z");
const END = new Date("2026-04-30T00:00:00Z");

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];

describe("credit notes of cancelled invoices (report totals)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let contactId: string;
  let seq = 0;

  // One line at 24%: `net` is the base, VAT is 24% of it, total is both.
  async function invoice(status: SaleStatus, net: number) {
    const tax = net * 0.24;
    const [inv] = await insertInvoices(db, {
      orgId: ORG,
      contactId,
      contactName: "C",
      number: `I-${++seq}`,
      issueDate: "2026-04-02",
      status,
      subtotal: net.toFixed(2),
      taxAmount: tax.toFixed(2),
      total: (net + tax).toFixed(2),
      balance: (net + tax).toFixed(2),
    });
    await insertSaleLines(db, {
      saleId: inv.id,
      name: "L",
      quantity: "1",
      unitPrice: net.toFixed(2),
      taxRate: "24.00",
      taxAmount: tax.toFixed(2),
      lineTotal: (net + tax).toFixed(2),
    });
    return inv.id;
  }

  async function creditNote(net: number, invoiceId: string | null) {
    const tax = net * 0.24;
    const [cn] = await insertCreditNotes(db, {
      orgId: ORG,
      contactId,
      contactName: "C",
      number: `CN-${++seq}`,
      invoiceId,
      issueDate: "2026-04-20",
      status: SALE.PUBLISHED,
      subtotal: net.toFixed(2),
      taxAmount: tax.toFixed(2),
      total: (net + tax).toFixed(2),
      reason: "return",
    });
    await insertSaleLines(db, {
      saleId: cn.id,
      name: "L",
      quantity: "1",
      unitPrice: net.toFixed(2),
      taxRate: "24.00",
      taxAmount: tax.toFixed(2),
      lineTotal: (net + tax).toFixed(2),
    });
  }

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    await db
      .insert(organisations)
      .values([
        testOrg({ id: ORG, name: "A", slug: "a3", vatRegistered: true }),
        testOrg({ id: OTHER, name: "B", slug: "b3", vatRegistered: true }),
      ]);
    const [c] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "C" })
      .returning();
    contactId = c.id;
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("skips a credit note whose invoice is cancelled, in every revenue and VAT query", async () => {
    const live = await invoice(SALE.SENT, 100); // counted: base 100, VAT 24
    const cancelled = await invoice(SALE.CANCELLED, 200); // not counted
    await creditNote(50, live); // subtracted: base 50, VAT 12
    await creditNote(25, null); // standalone, subtracted: base 25, VAT 6
    // Cancelled invoice credited in part (net 100 of 200): both count as nothing.
    await creditNote(100, cancelled);

    // Revenue: 100 - 50 - 25 = 25.
    expect((await getRevenue(ORG, START, END, db)).total).toBe(25);

    const byClient = await getRevenueByClient(ORG, START, END, db);
    expect(byClient).toHaveLength(1);
    expect(byClient[0].total).toBe(25);

    const byPeriod = await getRevenueByPeriod(ORG, START, END, "month", db);
    expect(byPeriod).toHaveLength(1);
    expect(byPeriod[0].total).toBe(25);

    // VAT at 24%: base 100 - 50 - 25 = 25, VAT 24 - 12 - 6 = 6.
    const vat = await getOutputVat(ORG, START, END, db);
    expect(vat).toHaveLength(1);
    expect(vat[0]).toMatchObject({ rate: 24, taxableBase: 25, vatAmount: 6 });
  });
});
