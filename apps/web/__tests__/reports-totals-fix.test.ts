import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  creditNotes,
  creditNoteItems,
  expenses,
  expenseItems,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";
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
  async function invoice(status: number, net: number) {
    const tax = net * 0.24;
    const [inv] = await db
      .insert(invoices)
      .values({
        orgId: ORG,
        contactId,
        contactName: "C",
        invoiceNumber: `I-${++seq}`,
        issueDate: "2026-04-02",
        status,
        subtotal: net.toFixed(2),
        taxAmount: tax.toFixed(2),
        total: (net + tax).toFixed(2),
        balance: (net + tax).toFixed(2),
      })
      .returning();
    await db.insert(invoiceItems).values({
      invoiceId: inv.id,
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
    const [cn] = await db
      .insert(creditNotes)
      .values({
        orgId: ORG,
        contactId,
        contactName: "C",
        creditNoteNumber: `CN-${++seq}`,
        invoiceId,
        issueDate: "2026-04-20",
        status: CN.PUBLISHED,
        subtotal: net.toFixed(2),
        taxAmount: tax.toFixed(2),
        total: (net + tax).toFixed(2),
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    await db.insert(creditNoteItems).values({
      creditNoteId: cn.id,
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
    await db.insert(organisations).values([
      { id: ORG, name: "A", slug: "a3", vatRegistered: true },
      { id: OTHER, name: "B", slug: "b3", vatRegistered: true },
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
    const live = await invoice(S.SENT, 100); // counted: base 100, VAT 24
    const cancelled = await invoice(S.CANCELLED, 200); // not counted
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

describe("input VAT from expenses without lines", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let seq = 0;

  async function expense(v: {
    orgId?: string;
    date?: string;
    total: string;
    tax: string;
    rate?: string;
    withLine?: { taxRate: string };
  }) {
    const total = Number(v.total);
    const tax = Number(v.tax);
    const [e] = await db
      .insert(expenses)
      .values({
        orgId: v.orgId ?? ORG,
        expenseNumber: `X-${++seq}`,
        expenseDate: v.date ?? "2026-04-09",
        exchangeRate: v.rate ?? "1.000000",
        subtotal: (total - tax).toFixed(2),
        taxAmount: v.tax,
        total: v.total,
      })
      .returning();
    if (v.withLine) {
      await db.insert(expenseItems).values({
        expenseId: e.id,
        name: "L",
        quantity: "1",
        unitPrice: (total - tax).toFixed(2),
        taxRate: v.withLine.taxRate,
        taxAmount: v.tax,
        lineTotal: v.total,
      });
    }
  }

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    await db.insert(organisations).values([
      { id: ORG, name: "A", slug: "a4", vatRegistered: true },
      { id: OTHER, name: "B", slug: "b4", vatRegistered: true },
      {
        id: GR_ORG,
        name: "G",
        slug: "g4",
        vatRegistered: true,
        countryCode: "GR",
      },
    ]);
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("adds header-only expenses, never twice, and reconciles with the headers per rate", async () => {
    // With a line: base 100, VAT 24 at 24%.
    await expense({
      total: "124.00",
      tax: "24.00",
      withLine: { taxRate: "24.00" },
    });
    // No lines: 113 with VAT 13 means base 100 at 13%.
    await expense({ total: "113.00", tax: "13.00" });
    // No lines, no VAT: base 50 at 0%.
    await expense({ total: "50.00", tax: "0.00" });
    // No lines, rate 0.5: base 50 * 0.5 = 25, VAT 12 * 0.5 = 6, at 24%.
    await expense({ total: "62.00", tax: "12.00", rate: "0.500000" });
    // No lines, small receipt: 10.00 with VAT 1.94 is 24% (8.06 x 24% =
    // 1.9344), not 24.1%. Base 8.06.
    await expense({ total: "10.00", tax: "1.94" });
    // Outside the period and another organisation: not counted.
    await expense({ total: "999.00", tax: "99.00", date: "2026-05-02" });
    await expense({ orgId: OTHER, total: "999.00", tax: "99.00" });

    const rows = await getInputVat(ORG, START, END, db);
    const at = (rate: number) => rows.find((r) => r.rate === rate);
    expect(rows).toHaveLength(3);
    expect(at(24)!.taxableBase).toBeCloseTo(133.06, 2);
    expect(at(24)!.vatAmount).toBeCloseTo(31.94, 2);
    expect(at(13)).toMatchObject({ taxableBase: 100, vatAmount: 13 });
    expect(at(0)).toMatchObject({ taxableBase: 50, vatAmount: 0 });

    // Sum of the VAT report = the headers' tax in the base currency:
    // 24 + 13 + 0 + 12 * 0.5 + 1.94 = 44.94.
    expect(rows.reduce((s, r) => s + r.vatAmount, 0)).toBeCloseTo(44.94, 2);
  });

  it("takes the country's rate before the org's own odd one; tax not below total gives no row", async () => {
    // Greek org. One old line at an odd rate (24.07%) sits in its documents.
    await expense({
      orgId: GR_ORG,
      total: "124.07",
      tax: "24.07",
      withLine: { taxRate: "24.07" },
    });
    // Header only: 10.00 with VAT 1.94 is 24% (8.06 x 24% = 1.9344), not
    // 24.07% and not 24.1%.
    await expense({ orgId: GR_ORG, total: "10.00", tax: "1.94" });
    // Header only, tax 24.00 on a total of 10.00: no row from it.
    await expense({ orgId: GR_ORG, total: "10.00", tax: "24.00" });
    const rows = await getInputVat(GR_ORG, START, END, db);
    expect(rows.map((r) => r.rate)).toEqual([24.07, 24]);
    const at24 = rows.find((r) => r.rate === 24)!;
    expect(at24.taxableBase).toBeCloseTo(8.06, 2);
    expect(at24.vatAmount).toBeCloseTo(1.94, 2);
    expect(rows.reduce((s, r) => s + r.vatAmount, 0)).toBeCloseTo(26.01, 2);
  });
});
