import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  creditNotes,
  creditNoteItems,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";
import {
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
  getOutputVat,
  getOutstanding,
} from "@/lib/reports/queries";

// A cancelled invoice that published credit notes credit in full keeps
// counting in its own period, and the notes count in theirs. Any other
// cancelled invoice counts as nothing, and so do its credit notes.

const Q1 = [new Date("2026-01-01T00:00:00Z"), new Date("2026-03-31T00:00:00Z")];
const Q2 = [new Date("2026-04-01T00:00:00Z"), new Date("2026-06-30T00:00:00Z")];
type Db = Awaited<ReturnType<typeof createTestDb>>["db"];

describe("cancelled invoices and their credit notes in the reports", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let seq = 0;
  const contactOf = new Map<string, string>();

  async function org(): Promise<string> {
    const n = ++seq;
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    await db
      .insert(organisations)
      .values({ id, name: `O${n}`, slug: `cx-${n}`, vatRegistered: true });
    const [c] = await db
      .insert(contacts)
      .values({ orgId: id, displayName: "C" })
      .returning();
    contactOf.set(id, c.id);
    return id;
  }

  // One line at 24%: net 100 gives VAT 24 and total 124.
  const money = (net: number) => ({
    net: net.toFixed(2),
    tax: (net * 0.24).toFixed(2),
    total: (net * 1.24).toFixed(2),
  });

  async function invoice(
    orgId: string,
    status: number,
    net: number,
    date: string,
  ) {
    const m = money(net);
    const [inv] = await db
      .insert(invoices)
      .values({
        orgId,
        contactId: contactOf.get(orgId)!,
        contactName: "C",
        invoiceNumber: `I-${++seq}`,
        issueDate: date,
        status,
        subtotal: m.net,
        taxAmount: m.tax,
        total: m.total,
        balance: m.total,
      })
      .returning();
    await db.insert(invoiceItems).values({
      invoiceId: inv.id,
      name: "L",
      quantity: "1",
      unitPrice: m.net,
      taxRate: "24.00",
      taxAmount: m.tax,
      lineTotal: m.total,
    });
    return inv.id;
  }

  async function creditNote(
    orgId: string,
    invoiceId: string,
    net: number,
    date: string,
    status: number = CN.PUBLISHED,
    currencyCode = "EUR",
  ) {
    const m = money(net);
    const [cn] = await db
      .insert(creditNotes)
      .values({
        orgId,
        contactId: contactOf.get(orgId)!,
        contactName: "C",
        creditNoteNumber: `CN-${++seq}`,
        invoiceId,
        issueDate: date,
        status,
        currencyCode,
        subtotal: m.net,
        taxAmount: m.tax,
        total: m.total,
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    await db.insert(creditNoteItems).values({
      creditNoteId: cn.id,
      name: "L",
      quantity: "1",
      unitPrice: m.net,
      taxRate: "24.00",
      taxAmount: m.tax,
      lineTotal: m.total,
    });
  }

  // Revenue, by client, by period and the VAT base must always agree.
  async function figures(orgId: string, [from, to]: Date[]) {
    const [rev, clients, periods, vat] = await Promise.all([
      getRevenue(orgId, from, to, db),
      getRevenueByClient(orgId, from, to, db),
      getRevenueByPeriod(orgId, from, to, "month", db),
      getOutputVat(orgId, from, to, db),
    ]);
    const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
    const revenue = rev.total;
    expect(sum(clients.map((c) => c.total))).toBeCloseTo(revenue, 2);
    expect(sum(periods.map((p) => p.total))).toBeCloseTo(revenue, 2);
    expect(sum(vat.map((v) => v.taxableBase))).toBeCloseTo(revenue, 2);
    return { revenue, vat: sum(vat.map((v) => v.vatAmount)) };
  }

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("credited in full in a later quarter: Q1 keeps 100 and VAT 24, Q2 shows -100 and -24", async () => {
    const o = await org();
    const inv = await invoice(o, S.CANCELLED, 100, "2026-03-31");
    await creditNote(o, inv, 100, "2026-04-10");
    const q1 = await figures(o, Q1);
    expect(q1.revenue).toBeCloseTo(100, 2);
    expect(q1.vat).toBeCloseTo(24, 2);
    const q2 = await figures(o, Q2);
    expect(q2.revenue).toBeCloseTo(-100, 2);
    expect(q2.vat).toBeCloseTo(-24, 2);
    // Nothing is owed on a cancelled invoice: unpaid numbers do not move.
    expect((await getOutstanding(o, db)).total).toBe(0);
  });

  it("credited in full in the same period: 0 and 0", async () => {
    const o = await org();
    const inv = await invoice(o, S.CANCELLED, 100, "2026-02-01");
    await creditNote(o, inv, 100, "2026-02-10");
    const q1 = await figures(o, Q1);
    expect(q1.revenue).toBeCloseTo(0, 2);
    expect(q1.vat).toBeCloseTo(0, 2);
  });

  it("credited in part, then cancelled: the invoice and the note count as nothing", async () => {
    const o = await org();
    const inv = await invoice(o, S.CANCELLED, 100, "2026-03-31");
    await creditNote(o, inv, 40, "2026-04-10");
    expect(await figures(o, Q1)).toEqual({ revenue: 0, vat: 0 });
    expect(await figures(o, Q2)).toEqual({ revenue: 0, vat: 0 });
  });

  it("two partial notes that add up to the full amount: same as one full note", async () => {
    const o = await org();
    const inv = await invoice(o, S.CANCELLED, 100, "2026-03-31");
    // Totals 74.40 + 49.60 = 124.00, the invoice total.
    await creditNote(o, inv, 60, "2026-04-05");
    await creditNote(o, inv, 40, "2026-04-06");
    const q1 = await figures(o, Q1);
    expect(q1.revenue).toBeCloseTo(100, 2);
    expect(q1.vat).toBeCloseTo(24, 2);
    const q2 = await figures(o, Q2);
    expect(q2.revenue).toBeCloseTo(-100, 2);
    expect(q2.vat).toBeCloseTo(-24, 2);
  });

  it("a draft or cancelled note does not make the credit full", async () => {
    const o = await org();
    const inv = await invoice(o, S.CANCELLED, 100, "2026-03-31");
    await creditNote(o, inv, 100, "2026-04-10", CN.DRAFT);
    await creditNote(o, inv, 100, "2026-04-11", CN.CANCELLED);
    expect(await figures(o, Q1)).toEqual({ revenue: 0, vat: 0 });
    expect(await figures(o, Q2)).toEqual({ revenue: 0, vat: 0 });
  });

  it("a credit 1 cent short of the total is full; 10 cents short is not", async () => {
    // Invoice net 100 at 24%: total 124.00. Notes of net 99.99 (total
    // 123.9876, stored 123.99) are 1 cent short; net 99.92 (123.90) is 10 short.
    const short = async (net: number) => {
      const o = await org();
      const inv = await invoice(o, S.CANCELLED, 100, "2026-03-31");
      await creditNote(o, inv, net, "2026-04-10");
      return figures(o, Q1);
    };
    const full = await short(99.99);
    expect(full.revenue).toBeCloseTo(100, 2);
    expect(full.vat).toBeCloseTo(24, 2);
    expect(await short(99.92)).toEqual({ revenue: 0, vat: 0 });
  });

  it("a note in another currency with the same number does not make the credit full", async () => {
    const o = await org();
    const inv = await invoice(o, S.CANCELLED, 100, "2026-03-31");
    // 124.00 in JPY is not 124.00 in EUR: the invoice stays uncredited.
    await creditNote(o, inv, 100, "2026-04-10", CN.PUBLISHED, "JPY");
    expect(await figures(o, Q1)).toEqual({ revenue: 0, vat: 0 });
  });

  it("another organisation's note neither completes the credit nor counts", async () => {
    const a = await org();
    const b = await org();
    const inv = await invoice(a, S.CANCELLED, 100, "2026-03-31");
    // The note belongs to org B but points at org A's invoice.
    await creditNote(b, inv, 100, "2026-04-10");
    expect(await figures(a, Q1)).toEqual({ revenue: 0, vat: 0 });
    expect(await figures(b, Q2)).toEqual({ revenue: 0, vat: 0 });
  });

  it("an invoice that is not cancelled is unchanged: its note is subtracted", async () => {
    const o = await org();
    const inv = await invoice(o, S.SENT, 100, "2026-03-31");
    await creditNote(o, inv, 40, "2026-04-10");
    const q1 = await figures(o, Q1);
    expect(q1.revenue).toBeCloseTo(100, 2);
    const q2 = await figures(o, Q2);
    expect(q2.revenue).toBeCloseTo(-40, 2);
    expect(q2.vat).toBeCloseTo(-9.6, 2);
  });
});
