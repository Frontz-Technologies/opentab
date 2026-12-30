import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  contacts,
  documentFlags,
  documents,
  expenseItems,
  expenses,
  inboundDocuments,
  organisations,
} from "@opentab/db/schema";
import {
  SALE,
  insertCreditNotes,
  insertInvoices,
  insertSaleLines,
  type SaleStatus,
} from "./helpers/sale-rows";
import {
  setupToolDb,
  ctxFor,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";
import { setSharedDb } from "./helpers/shared-db-mock";
import { seedBill } from "./helpers/purchase-view";

// `getVatReport` (the VAT page action) and `listExceptions` read the global
// db and the session; both are pointed at the same PGlite database.
vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u1", name: "U", email: "u@example.test", locale: "en" },
    org: { id: "11111111-1111-4111-8111-111111111111", countryCode: "GR" },
    role: "owner",
  }),
}));

import { getVatReport } from "@/__tests__/helpers/report-actions";
import { runCatalogueTool } from "./helpers/tool-catalogue-db";

// Today is 2026-07-15. Organisation A (Greece) files quarterly, so the
// current period is Q3 (open) and the previous one is Q2 2026.
// Q2 documents (VAT, base):
//   sales 24%: 04-10 240/1000, 06-30 USD at 0.92 22.08/92, credit note
//   06-01 -24/-100 -> 238.08 on a base of 992
//   sales 13%: 05-02 65/500;  sales 0%: 05-20 0/200
//   purchases 24%: 04-15 24/100; 13%: 06-30 6.5/50; 0%: 04-20 0/100
// Not counted: draft, outside the quarter, organisation B.
// output 303.08, input 30.5, net 272.58.
const Q2 = { totalOutput: 303.08, totalInput: 30.5, netPayable: 272.58 };

describe("get_vat_position", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let contactId: string;
  let contactB: string;
  let seq = 0;
  const ids: Record<string, string> = {};
  const run = (input: unknown = {}, org = ORG_A, now?: string) =>
    runCatalogueTool(
      "get_vat_position",
      ctxFor(db, org, now),
      input,
    ) as Promise<Record<string, any>>;
  const setOrg = (org: string, v: Partial<typeof organisations.$inferInsert>) =>
    db.update(organisations).set(v).where(eq(organisations.id, org));

  type Line = { rate: string; tax: string; total: string; price: string };
  const line = (rate: string, tax: string, price: string): Line => ({
    rate,
    tax,
    price,
    total: (Number(price) + Number(tax)).toFixed(2),
  });
  async function invoice(
    orgId: string,
    status: SaleStatus,
    date: string,
    lines: Line[],
    extra: { currency?: string; rate?: string } = {},
  ) {
    const total = lines.reduce((s, l) => s + Number(l.total), 0);
    const tax = lines.reduce((s, l) => s + Number(l.tax), 0);
    const [inv] = await insertInvoices(db, {
      orgId,
      contactId: orgId === ORG_B ? contactB : contactId,
      contactName: "C",
      number: `V-${++seq}`,
      issueDate: date,
      status,
      currencyCode: extra.currency ?? "EUR",
      exchangeRate: extra.rate ?? "1.000000",
      subtotal: (total - tax).toFixed(2),
      taxAmount: tax.toFixed(2),
      total: total.toFixed(2),
      balance: total.toFixed(2),
    });
    await insertSaleLines(
      db,
      lines.map((l, i) => ({
        saleId: inv.id,
        sortOrder: i,
        name: "Line",
        quantity: "1",
        unitPrice: l.price,
        taxRate: l.rate,
        taxAmount: l.tax,
        lineTotal: l.total,
      })),
    );
    return inv.id;
  }
  async function expense(date: string, lines: Line[], orgId = ORG_A) {
    const total = lines.reduce((s, l) => s + Number(l.total), 0);
    const tax = lines.reduce((s, l) => s + Number(l.tax), 0);
    const [e] = await db
      .insert(expenses)
      .values({
        orgId,
        expenseNumber: `VE-${++seq}`,
        expenseDate: date,
        subtotal: (total - tax).toFixed(2),
        taxAmount: tax.toFixed(2),
        total: total.toFixed(2),
      })
      .returning();
    await db.insert(expenseItems).values(
      lines.map((l) => ({
        expenseId: e.id,
        name: "Item",
        unitPrice: l.price,
        taxRate: l.rate,
        taxAmount: l.tax,
        lineTotal: l.total,
      })),
    );
    return e.id;
  }

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    setSharedDb(db);
    await setOrg(ORG_A, {
      countryCode: "GR",
      vatRegistered: true,
      taxSettings: { vatPeriod: "quarterly", entityType: "ike" },
    });
    const [c] = await db
      .insert(contacts)
      .values({ orgId: ORG_A, displayName: "C" })
      .returning();
    contactId = c.id;
    const [cb] = await db
      .insert(contacts)
      .values({ orgId: ORG_B, displayName: "B" })
      .returning();

    ids.q2Invoice = await invoice(ORG_A, SALE.SENT, "2026-04-10", [
      line("24.00", "240.00", "1000.00"),
    ]);
    await invoice(ORG_A, SALE.PAID, "2026-05-02", [
      line("13.00", "65.00", "500.00"),
    ]);
    await invoice(ORG_A, SALE.SENT, "2026-05-20", [
      line("0.00", "0.00", "200.00"),
    ]);
    await invoice(
      ORG_A,
      SALE.PUBLISHED,
      "2026-06-30",
      [line("24.00", "24.00", "100.00")],
      { currency: "USD", rate: "0.920000" },
    );
    await invoice(ORG_A, SALE.DRAFT, "2026-04-11", [
      line("24.00", "999.00", "1.00"),
    ]);
    await invoice(ORG_A, SALE.SENT, "2026-03-31", [
      line("24.00", "777.00", "1.00"),
    ]);
    ids.q3Invoice = await invoice(ORG_A, SALE.SENT, "2026-07-01", [
      line("24.00", "50.00", "200.00"),
    ]);
    const [cn] = await insertCreditNotes(db, {
      orgId: ORG_A,
      contactId,
      contactName: "C",
      number: "VCN-1",
      issueDate: "2026-06-01",
      status: SALE.PUBLISHED,
      subtotal: "100.00",
      taxAmount: "24.00",
      total: "124.00",
      reason: "return",
    });
    await insertSaleLines(db, {
      saleId: cn.id,
      sortOrder: 0,
      name: "Line",
      quantity: "1",
      unitPrice: "100.00",
      taxRate: "24.00",
      taxAmount: "24.00",
      lineTotal: "124.00",
    });
    ids.q2Expense = await expense("2026-04-15", [
      line("24.00", "24.00", "100.00"),
    ]);
    await expense("2026-06-30", [line("13.00", "6.50", "50.00")]);
    // The one purchase with no VAT is a bill: to-dos are read from documents.
    await seedBill(db, ORG_A, {
      expenseDate: "2026-04-20",
      total: "100.00",
      taxAmount: "0.00",
    });
    ids.q1Expense = await expense("2026-03-30", [
      line("24.00", "500.00", "1.00"),
    ]);
    await db.insert(inboundDocuments).values({
      direction: "purchase",
      orgId: ORG_A,
      countryCode: "GR",
      kind: "invoice",
      externalRef: "UNPROC-1",
      issueDate: "2026-05-05",
    });
    contactB = cb.id;
    await invoice(ORG_B, SALE.SENT, "2026-04-10", [
      line("24.00", "9999.00", "1.00"),
    ]);
  }, 60_000);

  afterAll(async () => {
    await teardown();
  });

  it("totals and rows equal the VAT report page for the same dates", async () => {
    const out = await run({ which: "previous" });
    const page = await getVatReport("2026-04-01", "2026-06-30");
    expect(out.status).toBe("ok");
    expect(out.period).toMatchObject({
      kind: "quarterly",
      source: "setting",
      start: "2026-04-01",
      end: "2026-06-30",
      complete: true,
      daysLeft: 0,
    });
    const r = (n: number) => Math.round(n * 100) / 100;
    expect(out.figures.totalOutput).toBe(r(page.totalOutput));
    expect(out.figures.totalInput).toBe(r(page.totalInput));
    expect(out.figures.netPayable).toBe(r(page.netPayable));
    expect(out.figures).toMatchObject(Q2);
    const rows = (x: typeof page.output) =>
      x.map((v) => ({
        ...v,
        taxableBase: r(v.taxableBase),
        vatAmount: r(v.vatAmount),
      }));
    expect(out.figures.outputVat).toEqual(rows(page.output));
    expect(out.figures.inputVat).toEqual(rows(page.input));
    expect(out.figures.direction).toBe("payable");
    const out24 = out.figures.outputVat.find((x: any) => x.rate === 24);
    expect(out24).toMatchObject({ taxableBase: 992, vatAmount: 238.08 });
  });

  it("the previous period steps back one filing period", async () => {
    const out = await run({ which: "previous" }, ORG_A, "2026-07-15T12:00:00Z");
    expect(out.figures.direction).toBe("payable");
    // Q1 is the quarter before the one that holds 15 April.
    const q1 = await run({ which: "previous" }, ORG_A, "2026-04-15T12:00:00Z");
    expect(q1.period.start).toBe("2026-01-01");
    expect(q1.figures.totalOutput).toBe(777);
    // Q1 holds the 03-31 sale (777) and the 03-30 purchase (500).
    expect(q1.figures.netPayable).toBe(277);
    expect(q1.figures.direction).toBe("payable");
    await setOrg(ORG_A, { taxSettings: { vatPeriod: "monthly" } });
    const march = await run(
      { which: "previous" },
      ORG_A,
      "2026-04-15T12:00:00Z",
    );
    expect(march.period).toMatchObject({
      start: "2026-03-01",
      end: "2026-03-31",
    });
    await setOrg(ORG_A, {
      taxSettings: { vatPeriod: "quarterly", entityType: "ike" },
    });
  });

  it("an open period says so, and counts the days left", async () => {
    const out = await run();
    expect(out.period).toMatchObject({
      start: "2026-07-01",
      end: "2026-09-30",
      complete: false,
      daysLeft: 77,
    });
    const codes = out.meta.caveats.map((c: any) => c.code);
    expect(codes).toContain("period_open");
    expect(codes).toContain("carry_forward_not_modelled");
    expect(out.figures.totalOutput).toBe(50);
  });

  it("follows the monthly setting, and assumes monthly when it is not set", async () => {
    await setOrg(ORG_A, { taxSettings: { vatPeriod: "monthly" } });
    const monthly = await run({}, ORG_A, "2026-05-10T12:00:00Z");
    expect(monthly.period).toMatchObject({
      kind: "monthly",
      source: "setting",
      start: "2026-05-01",
      end: "2026-05-31",
    });
    expect(monthly.figures.totalOutput).toBe(65);

    for (const unset of [null, {}, { vatPeriod: "weekly" }, "junk"]) {
      await setOrg(ORG_A, { taxSettings: unset });
      const out = await run({}, ORG_A, "2026-05-10T12:00:00Z");
      expect(out.period).toMatchObject({
        kind: "monthly",
        source: "default_assumed",
        start: "2026-05-01",
        end: "2026-05-31",
      });
      expect(out.meta.caveats.map((c: any) => c.code)).toContain(
        "vat_period_assumed",
      );
    }
    await setOrg(ORG_A, {
      taxSettings: { vatPeriod: "quarterly", entityType: "ike" },
    });
  });

  it("reports data gaps so a missing document is not read as zero", async () => {
    const out = await run({ which: "previous" });
    expect(out.dataGaps).toEqual({
      expensesMissingVat: 1,
      unprocessedSourceRecords: 1,
      openFlags: 0,
    });
    const codes = out.meta.caveats.map((c: any) => c.code);
    expect(codes).toContain("missing_vat_is_a_guess");
    expect(codes).toContain("no_connectors");
  });

  it("counts open flags on records dated in the period, once each", async () => {
    const [inbound] = await db
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: ORG_A,
        countryCode: "GR",
        kind: "invoice",
        externalRef: "FLAGGED-1",
        issueDate: "2026-05-06",
      })
      .returning();
    // Flags of purchases sit on bills; these two add to no total of later tests.
    const bill = async (expenseDate: string) =>
      (
        await seedBill(db, ORG_A, {
          expenseDate,
          supplierInvoiceNumber: `FLAG-${expenseDate}`,
        })
      ).id;
    const q2Bill = await bill("2026-04-15");
    const q1Bill = await bill("2026-03-30");
    const open = (v: Partial<typeof documentFlags.$inferInsert>) => ({
      orgId: ORG_A,
      kind: "possible_duplicate",
      ...v,
    });
    await db.insert(documentFlags).values([
      open({ documentId: q2Bill }),
      open({ kind: "amount_mismatch", documentId: q2Bill }),
      open({ documentId: ids.q2Invoice }),
      open({ inboundDocumentId: inbound.id }),
      // Dated outside the quarter, or no longer open: not counted.
      open({ documentId: q1Bill }),
      open({ documentId: ids.q3Invoice }),
      open({ documentId: q2Bill, status: "resolved" }),
    ]);
    try {
      const q2 = await run({ which: "previous" });
      expect(q2.dataGaps.openFlags).toBe(4);
      const q3 = await run();
      expect(q3.dataGaps.openFlags).toBe(1);
    } finally {
      await db.delete(documentFlags).where(eq(documentFlags.orgId, ORG_A));
      for (const id of [q2Bill, q1Bill]) {
        await db.delete(documents).where(eq(documents.id, id));
      }
      await db
        .delete(inboundDocuments)
        .where(eq(inboundDocuments.id, inbound.id));
    }
  });

  it("states that supplier credit notes are subtracted only when synced", async () => {
    const out = await run({ which: "previous" });
    expect(out.meta.caveats.map((c: any) => c.code)).toContain(
      "supplier_credit_notes_partial",
    );
  });

  it("never states a filing deadline", async () => {
    const out = await run();
    expect(out.dueDate).toBeNull();
    expect(out.dueDateNote).toMatch(/Do not state one/);
  });

  it("not registered gives a status and no amounts; unset is detected from invoices", async () => {
    await setOrg(ORG_A, { vatRegistered: false });
    const no = await run({ which: "previous" });
    expect(no).toMatchObject({
      status: "not_vat_registered",
      registeredSource: "setting",
      figures: null,
      dataGaps: null,
    });
    expect(no.note).toMatch(/not marked as VAT registered/);

    // Unset, and an invoice that charged VAT exists: detected as registered.
    await setOrg(ORG_A, { vatRegistered: null });
    const detected = await run({ which: "previous" });
    expect(detected).toMatchObject({
      status: "ok",
      registeredSource: "detected",
    });
    expect(detected.figures).toMatchObject(Q2);

    // Unset and no invoice with VAT (organisation B has only a 24% one that
    // we make 0%): detected as not registered.
    await db.execute(sql`
      update document_line_tax set amount = 0, rate = 0, category_code = 'Z'
      where org_id = ${ORG_B}`);
    await db.execute(sql`
      update document set vat_total = 0, line_net_total = tax_inclusive_total,
        tax_exclusive_total = tax_inclusive_total
      where org_id = ${ORG_B} and direction = 'sale'`);
    const none = await run({ which: "previous" }, ORG_B);
    expect(none).toMatchObject({
      status: "not_vat_registered",
      registeredSource: "detected",
      figures: null,
    });
    await setOrg(ORG_A, { vatRegistered: true });
  });

  it("registered with only 0% invoices still returns amounts; more input than output is a credit", async () => {
    await setOrg(ORG_B, {
      countryCode: "GR",
      vatRegistered: true,
      taxSettings: { vatPeriod: "quarterly" },
    });
    const out = await run({ which: "previous" }, ORG_B);
    expect(out.status).toBe("ok");
    expect(out.figures.totalOutput).toBe(0);
    expect(out.figures.direction).toBe("zero");

    await expense("2026-05-05", [line("24.00", "24.00", "100.00")], ORG_B);
    const credit = await run({ which: "previous" }, ORG_B);
    expect(credit.figures).toMatchObject({
      totalInput: 24,
      netPayable: -24,
      direction: "credit",
    });
  });

  it("a country without a VAT report gets unsupported_country and no amounts", async () => {
    const base = ctxFor(db, ORG_A);
    const ctx = { ...base, org: { ...base.org, countryCode: "DE" } };
    const out = (await runCatalogueTool("get_vat_position", ctx, {})) as any;
    expect(out).toMatchObject({
      status: "unsupported_country",
      figures: null,
      registeredSource: null,
    });
  });

  it("ignores an orgId in the input and keeps organisations apart", async () => {
    await expect(run({ which: "previous", orgId: ORG_B })).rejects.toThrow(
      /invalid_input/,
    );
    const b = await run({ which: "previous" }, ORG_B);
    expect(b.figures.totalOutput).not.toBe(Q2.totalOutput);
    await expect(run({ which: "next" })).rejects.toThrow(/invalid_input/);
  });
});
