import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  expenses,
  invoices,
} from "@opentab/db/schema";
import { createTestDb } from "@opentab/db/test-utils";
import {
  getExpenseTotal,
  getExpensesByCategory,
  getInputVat,
  getOutputVat,
  getOutstanding,
  getOutstandingAgeing,
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
  listOutstandingInvoices,
} from "@/lib/reports/queries";
import { asApp } from "../books/writer-fixtures";
import { credits, put } from "./doc-put";
import { createOrg } from "./seed-business";

// Hand-calculated cases of reports that read `document`: every figure below was
// worked out on paper, none comes from the code under test. Each case also reads a
// second organisation whose documents must not show up.

const S = new Date("2026-01-01T00:00:00Z");
const E = new Date("2026-12-31T00:00:00Z");
const TODAY = "2026-04-15";

describe("reports read document: hand-calculated figures", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let n = 0;
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  afterAll(async () => teardown());

  const org = (vat: boolean | null = true) => createOrg(db, `fig${++n}`, vat);
  const as = <T>(id: string, fn: Parameters<typeof asApp<T>>[2]) =>
    asApp(db, id, fn);
  const revenue = (id: string) => as(id, (tx) => getRevenue(id, S, E, tx));
  const owed = (id: string) =>
    as(id, async (tx) => ({
      totals: await getOutstanding(id, tx, { today: TODAY }),
      list: await listOutstandingInvoices(
        id,
        { today: TODAY, filter: "all", limit: 10, offset: 0 },
        tx,
      ),
      ageing: await getOutstandingAgeing(id, TODAY, tx),
    }));

  // A second organisation with one plain invoice of 70.00; no case may see it.
  async function other() {
    const o = await org();
    await put(db, o.orgId, {
      kind: "invoice",
      net: 7000,
      contactId: o.contactIds[0],
    });
    return o.orgId;
  }

  describe("M-1 revenue is the net of the lines", () => {
    it("stamp duty and fees are no revenue, withholding is not deducted", async () => {
      const a = await org();
      // 1,000.00 net, 36.00 stamp duty, 200.00 withholding: payable 836.00, revenue 1,000.00.
      await put(db, a.orgId, {
        kind: "invoice",
        net: 100000,
        other: 3600,
        withholding: 20000,
        contactId: a.contactIds[0],
      });
      const b = await other();
      expect(await revenue(a.orgId)).toEqual({ total: 1000, count: 1 });
      expect(await revenue(b)).toEqual({ total: 70, count: 1 });
      const byClient = await as(a.orgId, (tx) =>
        getRevenueByClient(a.orgId, S, E, tx),
      );
      expect(byClient.map((r) => r.total)).toEqual([1000]);
      const byPeriod = await as(a.orgId, (tx) =>
        getRevenueByPeriod(a.orgId, S, E, "month", tx),
      );
      expect(byPeriod).toEqual([{ bucket: "2026-02-01", total: 1000 }]);
      // M-8: stamp duty is no part of the 0% base either.
      const vat = await as(a.orgId, (tx) => getOutputVat(a.orgId, S, E, tx));
      expect(vat).toEqual([
        { rate: 0, label: "0%", taxableBase: 1000, vatAmount: 0 },
      ]);
    });

    it("a purchase keeps its fees: bill 100.00 + 5.00 fee costs 105.00 net, 129.00 with 24.00 VAT", async () => {
      const reclaims = await org(true);
      const gross = await org(false);
      for (const o of [reclaims, gross])
        await put(db, o.orgId, {
          kind: "bill",
          net: 10000,
          vat: 2400,
          other: 500,
        });
      const total = (id: string) =>
        as(id, (tx) => getExpenseTotal(id, S, E, tx));
      expect(await total(reclaims.orgId)).toEqual({ total: 105, count: 1 });
      expect(await total(gross.orgId)).toEqual({ total: 129, count: 1 });
      const cats = await as(reclaims.orgId, (tx) =>
        getExpensesByCategory(reclaims.orgId, S, E, tx),
      );
      expect(cats.map((c) => c.total)).toEqual([105]);
    });

    it("M-8: a fee stays out of the 0% input VAT base", async () => {
      const a = await org();
      await put(db, a.orgId, { kind: "bill", net: 10000, other: 500 });
      const b = await org();
      await put(db, b.orgId, { kind: "bill", net: 4000 });
      const vat = (id: string) => as(id, (tx) => getInputVat(id, S, E, tx));
      expect(await vat(a.orgId)).toEqual([
        { rate: 0, label: "0%", taxableBase: 100, vatAmount: 0 },
      ]);
      expect(await vat(b.orgId)).toEqual([
        { rate: 0, label: "0%", taxableBase: 40, vatAmount: 0 },
      ]);
    });
  });

  describe("M-6 known rates", () => {
    it("a rate on a document line decides the rate of an expense without lines", async () => {
      // A bill line at 7.5% (20.00 + 1.50) and an old expense without lines: total 0.51, tax 0.04,
      // base 0.47. 7.5% of 0.47 is 0.035, within one cent of 0.04, so the header takes 7.5%;
      // without the known rate it would be 0.04 / 0.47 = 8.5%. Sum: base 20.47, VAT 1.54.
      const a = await org();
      await put(db, a.orgId, { kind: "bill", net: 2000, vat: 150, rate: 7.5 });
      const header = (orgId: string) =>
        db.insert(expenses).values({
          orgId,
          expenseNumber: "E-1",
          expenseDate: "2026-02-10",
          currencyCode: "EUR",
          exchangeRate: "1",
          subtotal: "0.47",
          taxAmount: "0.04",
          total: "0.51",
          contactName: "S",
        });
      await header(a.orgId);
      const b = await org();
      await header(b.orgId);
      const rows = (id: string) => as(id, (tx) => getInputVat(id, S, E, tx));
      expect(await rows(a.orgId)).toEqual([
        { rate: 7.5, label: "7.5%", taxableBase: 20.47, vatAmount: 1.54 },
      ]);
      // The other organisation knows no 7.5%: its header takes the plain ratio.
      expect(await rows(b.orgId)).toEqual([
        { rate: 8.5, label: "8.5%", taxableBase: 0.47, vatAmount: 0.04 },
      ]);
    });
  });

  describe("MM-3 known rates are VAT rates", () => {
    it("a stamp duty row on a bill is no known rate: the header takes the plain ratio", async () => {
      // Stamp duty of 3.65% on a bill line. An old expense without lines: base 100.00, tax 3.65.
      // Plain ratio 3.65 / 100.00 = 3.65%, rounded to 3.7%. As a known rate it would stay 3.65%.
      const a = await org();
      const bill = await put(db, a.orgId, {
        kind: "bill",
        net: 2000,
        noVatRow: true,
      });
      const [line] = await db
        .select()
        .from(documentLines)
        .where(eq(documentLines.documentId, bill));
      await db.insert(documentLineTaxes).values({
        orgId: a.orgId,
        documentId: bill,
        lineId: line.id,
        taxType: "stamp_duty",
        rate: "3.6500",
        baseAmount: "20.00",
        amount: "0.73",
      });
      await db.insert(expenses).values({
        orgId: a.orgId,
        expenseNumber: "E-2",
        expenseDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        subtotal: "100.00",
        taxAmount: "3.65",
        total: "103.65",
        contactName: "S",
      });
      expect(await as(a.orgId, (tx) => getInputVat(a.orgId, S, E, tx))).toEqual(
        [
          { rate: 3.7, label: "3.7%", taxableBase: 100, vatAmount: 3.65 },
          { rate: 0, label: "0%", taxableBase: 20, vatAmount: 0 },
        ],
      );
    });
  });

  describe("MM-3 a client in both stores", () => {
    it("takes the current name of the contact, one row, both totals", async () => {
      const a = await org();
      const c = a.contactIds[0];
      await put(db, a.orgId, { kind: "invoice", net: 10000, contactId: c });
      await db.insert(invoices).values({
        orgId: a.orgId,
        contactId: c,
        contactName: "Frozen old name",
        invoiceNumber: "INV-OLD",
        issueDate: "2026-02-10",
        dueDate: "2026-03-01",
        status: 2,
        currencyCode: "EUR",
        exchangeRate: "1",
        subtotal: "50.00",
        taxAmount: "0.00",
        total: "50.00",
        amountPaid: "0.00",
        balance: "50.00",
      });
      await db
        .update(contacts)
        .set({ displayName: "Current name" })
        .where(eq(contacts.id, c));
      const rows = await as(a.orgId, (tx) =>
        getRevenueByClient(a.orgId, S, E, tx),
      );
      expect(rows.map((r) => [r.displayName, r.total, r.invoiceCount])).toEqual(
        [["Current name", 150, 2]],
      );
    });
  });

  describe("M-2 one tolerance for a full credit", () => {
    const setup = async (creditGross: number) => {
      const a = await org();
      const inv = await put(db, a.orgId, {
        kind: "invoice",
        net: 10000,
        vat: 2400,
        due: "2026-03-01",
        contactId: a.contactIds[0],
      });
      // The credit note carries 24.00 VAT: its net is the gross less 24.00.
      const cn = await put(db, a.orgId, {
        kind: "credit_note",
        net: creditGross - 2400,
        vat: 2400,
        contactId: a.contactIds[0],
      });
      await credits(db, a.orgId, cn, inv, creditGross);
      return a.orgId;
    };

    it("invoice 124.00 with credit 123.98 is nothing open, not overdue, not counted", async () => {
      const id = await setup(12398);
      const b = await other();
      const r = await owed(id);
      expect(r.totals).toEqual({
        total: 0,
        count: 0,
        overdueTotal: 0,
        overdueCount: 0,
      });
      expect(r.list).toEqual({ rows: [], total: 0 });
      expect(r.ageing.every((x) => x.total === 0 && x.count === 0)).toBe(true);
      expect((await owed(b)).totals).toMatchObject({ count: 1, total: 70 });
    });

    it("the border is 0.05: credit 123.95 closes it, 123.94 leaves 0.06 open and overdue", async () => {
      const at = await owed(await setup(12395));
      const under = await owed(await setup(12394));
      expect(at.totals).toMatchObject({ count: 0, total: 0 });
      expect(under.totals).toEqual({
        total: 0.06,
        count: 1,
        overdueTotal: 0.06,
        overdueCount: 1,
      });
      expect(under.list.rows.map((x) => x.balance)).toEqual([0.06]);
    });

    it("a void invoice counts with its credit by the same border", async () => {
      const void_ = async (creditGross: number) => {
        const a = await org();
        const inv = await put(db, a.orgId, {
          kind: "invoice",
          status: "void",
          net: 10000,
          vat: 2400,
        });
        const cn = await put(db, a.orgId, {
          kind: "credit_note",
          net: creditGross - 2400,
          vat: 2400,
        });
        await credits(db, a.orgId, cn, inv, creditGross);
        return revenue(a.orgId);
      };
      // 100.00 - 99.95 = 0.05 for the pair; 123.94 does not cover the invoice: neither counts.
      expect(await void_(12395)).toEqual({ total: 0.05, count: 1 });
      expect(await void_(12394)).toEqual({ total: 0, count: 0 });
    });
  });

  describe("M-3 a credit over two invoices, one of them void", () => {
    it("only the share linked to the counted invoice reduces revenue and VAT", async () => {
      const a = await org();
      const A = await put(db, a.orgId, {
        kind: "invoice",
        status: "void",
        net: 10000,
        vat: 2400,
      });
      const B = await put(db, a.orgId, {
        kind: "invoice",
        net: 10000,
        vat: 2400,
      });
      const cn = await put(db, a.orgId, {
        kind: "credit_note",
        net: 10000,
        vat: 2400,
      });
      await credits(db, a.orgId, cn, A, 4960);
      await credits(db, a.orgId, cn, B, 7440);
      const b = await other();
      // B 100.00 - 74.40 / 1.24 = 100.00 - 60.00 = 40.00; VAT 24.00 - 14.40 = 9.60.
      expect(await revenue(a.orgId)).toEqual({ total: 40, count: 1 });
      expect(
        await as(a.orgId, (tx) => getOutputVat(a.orgId, S, E, tx)),
      ).toEqual([{ rate: 24, label: "24%", taxableBase: 40, vatAmount: 9.6 }]);
      expect(await revenue(b)).toEqual({ total: 70, count: 1 });
    });
  });

  describe("MM-1 the share divides by the credit's own total", () => {
    // A (void) and B are 100.00 net, 124.00 gross; the credit is 100.00 net, 124.00 gross.
    // 49.60 is linked to A. A does not count, so 49.60 / 124.00 = 0.4 of the credit falls away
    // and 0.6 stays: -60.00 net, -14.40 VAT. Revenue is B 100.00 - 60.00 = 40.00, VAT 24.00 - 14.40 = 9.60.
    const run = async (second: number | null | "none") => {
      const a = await org();
      const A = await put(db, a.orgId, {
        kind: "invoice",
        status: "void",
        net: 10000,
        vat: 2400,
      });
      const B = await put(db, a.orgId, {
        kind: "invoice",
        net: 10000,
        vat: 2400,
      });
      const cn = await put(db, a.orgId, {
        kind: "credit_note",
        net: 10000,
        vat: 2400,
      });
      await credits(db, a.orgId, cn, A, 4960);
      if (second !== "none") await credits(db, a.orgId, cn, B, second);
      return a.orgId;
    };

    it.each([
      ["only the link to the void invoice", "none"],
      ["a second link without an amount", null],
    ] as const)("%s", async (_name, second) => {
      const id = await run(second);
      const b = await other();
      expect(await revenue(id)).toEqual({ total: 40, count: 1 });
      expect(await as(id, (tx) => getOutputVat(id, S, E, tx))).toEqual([
        { rate: 24, label: "24%", taxableBase: 40, vatAmount: 9.6 },
      ]);
      expect(await revenue(b)).toEqual({ total: 70, count: 1 });
    });
  });

  describe("MM-3 links without an amount and small invoices", () => {
    const pair = async (second: boolean) => {
      const a = await org();
      const inv = (status: string) =>
        put(db, a.orgId, { kind: "invoice", status, net: 10000, vat: 2400 });
      const A = await inv("void");
      const cn = await put(db, a.orgId, {
        kind: "credit_note",
        net: 10000,
        vat: 2400,
      });
      await credits(db, a.orgId, cn, A, null);
      if (second) await credits(db, a.orgId, cn, await inv("issued"), null);
      return a.orgId;
    };

    it("links without an amount to a void invoice only: nothing counts", async () => {
      expect(await revenue(await pair(false))).toEqual({ total: 0, count: 0 });
    });

    it("links without an amount, one target counts: the credit counts whole, 100.00 - 100.00", async () => {
      expect(await revenue(await pair(true))).toEqual({ total: 0, count: 1 });
    });

    it("an unpaid invoice of 0.04 is owed; a void one with no credit does not count", async () => {
      const a = await org();
      await put(db, a.orgId, { kind: "invoice", net: 4 });
      const v = await org();
      await put(db, v.orgId, { kind: "invoice", status: "void", net: 4 });
      expect((await owed(a.orgId)).totals).toMatchObject({
        total: 0.04,
        count: 1,
      });
      expect(await revenue(v.orgId)).toEqual({ total: 0, count: 0 });
    });
  });

  describe("M-4 names of clients", () => {
    it("with a contact: one client, its current name, whatever the document says", async () => {
      const a = await org();
      const c = a.contactIds[0];
      await put(db, a.orgId, {
        kind: "invoice",
        net: 10000,
        contactId: c,
        name: "Old name",
      });
      await put(db, a.orgId, {
        kind: "invoice",
        net: 5000,
        contactId: c,
        name: "Older name",
      });
      const b = await org();
      await put(db, b.orgId, {
        kind: "invoice",
        net: 2000,
        contactId: b.contactIds[0],
        name: "Elsewhere",
      });
      await db
        .update(contacts)
        .set({ displayName: "Current name" })
        .where(eq(contacts.id, c));
      const rows = (id: string) =>
        as(id, (tx) => getRevenueByClient(id, S, E, tx));
      expect(
        (await rows(a.orgId)).map((r) => [
          r.displayName,
          r.total,
          r.invoiceCount,
        ]),
      ).toEqual([["Current name", 150, 2]]);
      expect(
        (await rows(b.orgId)).map((r) => [r.displayName, r.total]),
      ).toEqual([["C0", 20]]);
      const list = await owed(a.orgId);
      expect(list.list.rows.map((r) => r.contactName)).toEqual([
        "Current name",
        "Current name",
      ]);
    });

    it("without a contact: name and tax id make the client; no name at all is empty", async () => {
      const a = await org();
      await put(db, a.orgId, {
        kind: "invoice",
        net: 10000,
        name: "Alpha",
        taxId: "111",
      });
      await put(db, a.orgId, {
        kind: "invoice",
        net: 90000,
        name: "Beta",
        taxId: "222",
      });
      await put(db, a.orgId, {
        kind: "invoice",
        net: 5000,
        name: "Alpha",
        taxId: "111",
      });
      await put(db, a.orgId, {
        kind: "invoice",
        net: 3000,
        name: "Alpha",
        taxId: "333",
      });
      await put(db, a.orgId, { kind: "invoice", net: 1000 });
      const b = await other();
      const rows = await as(a.orgId, (tx) =>
        getRevenueByClient(a.orgId, S, E, tx),
      );
      expect(rows.map((r) => [r.displayName, r.total, r.invoiceCount])).toEqual(
        [
          ["Beta", 900, 1],
          ["Alpha", 150, 2],
          ["Alpha", 30, 1],
          [rows[3].displayName, 10, 1],
        ],
      );
      // No name and no tax id: the reader gives "" and the page says "unnamed client".
      expect(rows[3].displayName).toBe("");
      const list = (await owed(a.orgId)).list.rows;
      expect(list.map((r) => r.contactName).sort()).toEqual([
        "",
        "Alpha",
        "Alpha",
        "Alpha",
        "Beta",
      ]);
      expect(
        (await as(b, (tx) => getRevenueByClient(b, S, E, tx))).map(
          (r) => r.total,
        ),
      ).toEqual([70]);
    });
  });
});
