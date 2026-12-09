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
import { getOutputVat, getInputVat, getRevenue } from "@/lib/reports/queries";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const APRIL_START = new Date("2026-04-01T00:00:00Z");
const APRIL_END = new Date("2026-04-30T00:00:00Z");
const MAY_START = new Date("2026-05-01T00:00:00Z");
const MAY_END = new Date("2026-05-31T00:00:00Z");
const cents = (n: number) => Math.round(n * 100);

describe("VAT report base and documents (AC-6)", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let contactId: string;
  let otherContactId: string;
  let seq = 0;

  async function invoice(v: {
    orgId?: string;
    status: number;
    date: string;
    rate?: string;
    inclusive?: boolean;
    lines: { taxRate: string; tax: string; lineTotal: string; price: string }[];
  }) {
    const orgId = v.orgId ?? ORG;
    const total = v.lines.reduce((s, l) => s + Number(l.lineTotal), 0);
    const tax = v.lines.reduce((s, l) => s + Number(l.tax), 0);
    const [inv] = await db
      .insert(invoices)
      .values({
        orgId,
        contactId: orgId === ORG ? contactId : otherContactId,
        contactName: "C",
        invoiceNumber: `V-${++seq}`,
        issueDate: v.date,
        status: v.status,
        exchangeRate: v.rate ?? "1.000000",
        usesInclusiveTax: v.inclusive ?? false,
        subtotal: (total - tax).toFixed(2),
        taxAmount: tax.toFixed(2),
        total: total.toFixed(2),
        balance: total.toFixed(2),
      })
      .returning();
    await db.insert(invoiceItems).values(
      v.lines.map((l, i) => ({
        invoiceId: inv.id,
        sortOrder: i,
        name: "Line",
        quantity: "1",
        unitPrice: l.price,
        taxRate: l.taxRate,
        taxAmount: l.tax,
        lineTotal: l.lineTotal,
      })),
    );
    return inv.id;
  }

  async function creditNote(v: {
    status: number;
    date: string;
    lines: { taxRate: string; tax: string; lineTotal: string; price: string }[];
  }) {
    const total = v.lines.reduce((s, l) => s + Number(l.lineTotal), 0);
    const tax = v.lines.reduce((s, l) => s + Number(l.tax), 0);
    const [cn] = await db
      .insert(creditNotes)
      .values({
        orgId: ORG,
        contactId,
        contactName: "C",
        creditNoteNumber: `VCN-${++seq}`,
        issueDate: v.date,
        status: v.status,
        subtotal: (total - tax).toFixed(2),
        taxAmount: tax.toFixed(2),
        total: total.toFixed(2),
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    await db.insert(creditNoteItems).values(
      v.lines.map((l, i) => ({
        creditNoteId: cn.id,
        sortOrder: i,
        name: "Line",
        quantity: "1",
        unitPrice: l.price,
        taxRate: l.taxRate,
        taxAmount: l.tax,
        lineTotal: l.lineTotal,
      })),
    );
  }

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    await db.insert(organisations).values([
      { id: ORG, name: "A", slug: "a", vatRegistered: true },
      { id: OTHER, name: "B", slug: "b" },
    ]);
    const [c1, c2] = await db
      .insert(contacts)
      .values([
        { orgId: ORG, displayName: "C" },
        { orgId: OTHER, displayName: "O" },
      ])
      .returning();
    contactId = c1.id;
    otherContactId = c2.id;
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("exclusive prices: base unchanged, VAT unchanged", async () => {
    await invoice({
      status: S.SENT,
      date: "2026-04-02",
      lines: [
        {
          taxRate: "24.00",
          tax: "24.00",
          lineTotal: "124.00",
          price: "100.00",
        },
      ],
    });
    const rows = await getOutputVat(ORG, APRIL_START, APRIL_END, db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rate: 24,
      taxableBase: 100,
      vatAmount: 24,
    });
  });

  it("tax-inclusive price: base is the net amount, base + VAT is the line total", async () => {
    // Gross 25.93 at 6%: net 24.46, VAT 1.47. The unit price is the gross.
    await invoice({
      status: S.PAID,
      date: "2026-04-03",
      inclusive: true,
      lines: [
        { taxRate: "6.00", tax: "1.47", lineTotal: "25.93", price: "25.93" },
      ],
    });
    const rows = await getOutputVat(ORG, APRIL_START, APRIL_END, db);
    const six = rows.find((r) => r.rate === 6)!;
    expect(cents(six.taxableBase)).toBe(2446);
    expect(cents(six.vatAmount)).toBe(147);
    expect(cents(six.taxableBase + six.vatAmount)).toBe(2593);
  });

  it("foreign currency: base and VAT convert by the stored rate", async () => {
    await invoice({
      status: S.SENT,
      date: "2026-04-04",
      rate: "0.500000",
      lines: [
        {
          taxRate: "13.00",
          tax: "13.00",
          lineTotal: "113.00",
          price: "100.00",
        },
      ],
    });
    const rows = await getOutputVat(ORG, APRIL_START, APRIL_END, db);
    const r13 = rows.find((r) => r.rate === 13)!;
    expect(r13.taxableBase).toBe(50);
    expect(r13.vatAmount).toBe(6.5);
  });

  it("a published invoice adds its VAT; drafts and cancelled change nothing", async () => {
    const before = await getOutputVat(ORG, APRIL_START, APRIL_END, db);
    await invoice({
      status: S.PUBLISHED,
      date: "2026-04-05",
      lines: [
        {
          taxRate: "24.00",
          tax: "72.00",
          lineTotal: "372.00",
          price: "300.00",
        },
      ],
    });
    await invoice({
      status: S.DRAFT,
      date: "2026-04-05",
      lines: [
        {
          taxRate: "24.00",
          tax: "99.00",
          lineTotal: "999.00",
          price: "900.00",
        },
      ],
    });
    await invoice({
      status: S.CANCELLED,
      date: "2026-04-05",
      lines: [
        {
          taxRate: "24.00",
          tax: "99.00",
          lineTotal: "999.00",
          price: "900.00",
        },
      ],
    });
    const after = await getOutputVat(ORG, APRIL_START, APRIL_END, db);
    const rate = (rows: typeof before) => rows.find((r) => r.rate === 24)!;
    expect(rate(after).taxableBase - rate(before).taxableBase).toBe(300);
    expect(rate(after).vatAmount - rate(before).vatAmount).toBe(72);
  });

  it("a credit note in the same period takes its base and VAT off at the same rate", async () => {
    const before = await getOutputVat(ORG, APRIL_START, APRIL_END, db);
    await creditNote({
      status: CN.PUBLISHED,
      date: "2026-04-20",
      lines: [
        {
          taxRate: "24.00",
          tax: "24.00",
          lineTotal: "124.00",
          price: "100.00",
        },
      ],
    });
    await creditNote({
      status: CN.DRAFT,
      date: "2026-04-20",
      lines: [
        {
          taxRate: "24.00",
          tax: "50.00",
          lineTotal: "250.00",
          price: "200.00",
        },
      ],
    });
    await creditNote({
      status: CN.CANCELLED,
      date: "2026-04-20",
      lines: [
        {
          taxRate: "24.00",
          tax: "50.00",
          lineTotal: "250.00",
          price: "200.00",
        },
      ],
    });
    const after = await getOutputVat(ORG, APRIL_START, APRIL_END, db);
    const rate = (rows: typeof before) => rows.find((r) => r.rate === 24)!;
    expect(rate(before).taxableBase - rate(after).taxableBase).toBe(100);
    expect(rate(before).vatAmount - rate(after).vatAmount).toBe(24);
  });

  it("a full credit note in the period gives 0.00 base and 0.00 VAT for that invoice", async () => {
    const at = async () => {
      const rows = await getOutputVat(OTHER, APRIL_START, APRIL_END, db);
      return rows.find((r) => r.rate === 24);
    };
    await invoice({
      orgId: OTHER,
      status: S.PUBLISHED,
      date: "2026-04-10",
      lines: [
        {
          taxRate: "24.00",
          tax: "72.00",
          lineTotal: "372.00",
          price: "300.00",
        },
      ],
    });
    expect(await at()).toMatchObject({ taxableBase: 300, vatAmount: 72 });
    // The credit note helper writes to ORG; insert the other org's by hand.
    const [cn] = await db
      .insert(creditNotes)
      .values({
        orgId: OTHER,
        contactId: otherContactId,
        contactName: "O",
        creditNoteNumber: "OCN-1",
        issueDate: "2026-04-11",
        status: CN.SENT,
        subtotal: "300.00",
        taxAmount: "72.00",
        total: "372.00",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    await db.insert(creditNoteItems).values({
      creditNoteId: cn.id,
      name: "Line",
      quantity: "1",
      unitPrice: "300.00",
      taxRate: "24.00",
      taxAmount: "72.00",
      lineTotal: "372.00",
    });
    expect(await at()).toMatchObject({ taxableBase: 0, vatAmount: 0 });
  });

  it("a credit note in a later period reduces that period and can go negative", async () => {
    await creditNote({
      status: CN.PUBLISHED,
      date: "2026-05-05",
      lines: [
        {
          taxRate: "13.00",
          tax: "13.00",
          lineTotal: "113.00",
          price: "100.00",
        },
      ],
    });
    const may = await getOutputVat(ORG, MAY_START, MAY_END, db);
    expect(may).toHaveLength(1);
    expect(may[0]).toMatchObject({
      rate: 13,
      taxableBase: -100,
      vatAmount: -13,
    });
  });

  it("per rate, base + VAT equals the line totals, and the base equals revenue", async () => {
    const [rows, rev] = await Promise.all([
      getOutputVat(ORG, APRIL_START, APRIL_END, db),
      getRevenue(ORG, APRIL_START, APRIL_END, db),
    ]);
    // Counted in April: 124 + 25.93 + 56.5 (113 * 0.5) + 372 - credit note 124.
    const gross = 124 + 25.93 + 56.5 + 372 - 124;
    const base = rows.reduce((s, r) => s + r.taxableBase, 0);
    const vat = rows.reduce((s, r) => s + r.vatAmount, 0);
    expect(cents(base + vat)).toBe(cents(gross));
    expect(cents(base)).toBe(cents(rev.total));
  });

  it("input VAT uses the net base for tax-inclusive expenses and stays org scoped", async () => {
    const add = async (
      orgId: string,
      total: string,
      tax: string,
      rate: string,
    ) => {
      const [e] = await db
        .insert(expenses)
        .values({
          orgId,
          expenseNumber: `X-${++seq}`,
          expenseDate: "2026-04-09",
          subtotal: (Number(total) - Number(tax)).toFixed(2),
          taxAmount: tax,
          total,
        })
        .returning();
      await db.insert(expenseItems).values({
        expenseId: e.id,
        name: "L",
        quantity: "1",
        unitPrice: total, // inclusive: price is gross
        taxRate: rate,
        taxAmount: tax,
        lineTotal: total,
      });
    };
    await add(ORG, "25.93", "1.47", "6.00");
    await add(OTHER, "1000.00", "100.00", "6.00");
    const rows = await getInputVat(ORG, APRIL_START, APRIL_END, db);
    expect(rows).toHaveLength(1);
    expect(cents(rows[0].taxableBase)).toBe(2446);
    expect(cents(rows[0].vatAmount)).toBe(147);
  });
});
