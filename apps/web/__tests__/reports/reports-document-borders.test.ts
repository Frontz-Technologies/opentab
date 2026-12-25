import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { documentLines, documentLineTaxes } from "@opentab/db/schema";
import { createTestDb } from "@opentab/db/test-utils";
import {
  getExpensesByCategory,
  getOutputVat,
  getOutstanding,
  getOutstandingAgeing,
  listOutstandingInvoices,
} from "@/lib/reports/queries";
import { resolveReclaimsVat } from "@/lib/reports/vat-status";
import { asApp } from "../books/writer-fixtures";
import { put } from "./doc-put";
import { createOrg } from "./seed-business";

// Borders of the document readers, every figure worked out by hand. Each case also
// reads a second organisation that holds one document of its own.

const S = new Date("2026-01-01T00:00:00Z");
const E = new Date("2026-12-31T00:00:00Z");
const TODAY = "2026-04-15";

describe("document readers: borders", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let n = 0;
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  afterAll(async () => teardown());
  const org = (vat: boolean | null = true) => createOrg(db, `bd${++n}`, vat);

  describe("owed documents and ageing", () => {
    // Days past due on 2026-04-15: 0, 1, 30, 31, 60, 61, 90, 91.
    const DUES = [
      "2026-04-15",
      "2026-04-14",
      "2026-03-16",
      "2026-03-15",
      "2026-02-14",
      "2026-02-13",
      "2026-01-15",
      "2026-01-14",
    ];
    let a: string;
    let b: string;
    beforeAll(async () => {
      const o = await org();
      a = o.orgId;
      for (const due of DUES)
        await put(db, a, {
          kind: "invoice",
          net: 10000,
          due,
          contactId: o.contactIds[0],
        });
      // A debit note is owed too: 50.00, one day late.
      await put(db, a, {
        kind: "debit_note",
        net: 5000,
        due: "2026-04-14",
        contactId: o.contactIds[0],
      });
      // Never owed: credit note, draft, void.
      await put(db, a, {
        kind: "credit_note",
        net: 3000,
        contactId: o.contactIds[0],
      });
      await put(db, a, {
        kind: "invoice",
        status: "draft",
        net: 7000,
        contactId: o.contactIds[0],
      });
      await put(db, a, {
        kind: "invoice",
        status: "void",
        net: 6000,
        contactId: o.contactIds[0],
      });
      const other = await org();
      b = other.orgId;
      await put(db, b, {
        kind: "invoice",
        net: 900,
        due: "2026-04-01",
        contactId: other.contactIds[0],
      });
    });

    it("totals: 9 owed, 8 of them past due; due today is not late", async () => {
      const t = await asApp(db, a, (tx) =>
        getOutstanding(a, tx, { today: TODAY }),
      );
      expect(t).toEqual({
        total: 850,
        count: 9,
        overdueTotal: 750,
        overdueCount: 8,
      });
      const o = await asApp(db, b, (tx) =>
        getOutstanding(b, tx, { today: TODAY }),
      );
      expect(o).toEqual({
        total: 9,
        count: 1,
        overdueTotal: 9,
        overdueCount: 1,
      });
    });

    it("buckets at 0, 30, 31, 60, 61, 90 and 91 days", async () => {
      const ageing = await asApp(db, a, (tx) =>
        getOutstandingAgeing(a, TODAY, tx),
      );
      expect(
        Object.fromEntries(ageing.map((r) => [r.bucket, [r.total, r.count]])),
      ).toEqual({
        not_due: [100, 1],
        overdue_1_30: [250, 3],
        overdue_31_60: [200, 2],
        overdue_61_90: [200, 2],
        overdue_over_90: [100, 1],
        no_due_date: [0, 0],
      });
    });

    it("pages by due date: offset, limit, overdue filter and the total", async () => {
      const page = (filter: "all" | "overdue", limit: number, offset: number) =>
        asApp(db, a, (tx) =>
          listOutstandingInvoices(
            a,
            { today: TODAY, filter, limit, offset },
            tx,
          ),
        );
      const dues = (r: { rows: { dueDate: string | null }[] }) =>
        r.rows.map((x) => x.dueDate);
      expect(dues(await page("all", 3, 3))).toEqual([
        "2026-02-14",
        "2026-03-15",
        "2026-03-16",
      ]);
      expect(dues(await page("all", 5, 7))).toEqual([
        "2026-04-14",
        "2026-04-15",
      ]);
      const late = await page("overdue", 2, 0);
      expect(dues(late)).toEqual(["2026-01-14", "2026-01-15"]);
      expect(late.total).toBe(8);
      expect((await page("all", 3, 3)).total).toBe(9);
    });
  });

  it("a draft or a credit note does not make the business reclaim VAT", async () => {
    const draft = await org(null);
    await put(db, draft.orgId, {
      kind: "invoice",
      status: "draft",
      net: 10000,
      vat: 2400,
      contactId: draft.contactIds[0],
    });
    await put(db, draft.orgId, {
      kind: "credit_note",
      net: 10000,
      vat: 2400,
      contactId: draft.contactIds[0],
    });
    const issued = await org(null);
    await put(db, issued.orgId, {
      kind: "debit_note",
      net: 10000,
      vat: 2400,
      contactId: issued.contactIds[0],
    });
    const reclaims = (id: string) =>
      asApp(db, id, (tx) => resolveReclaimsVat(id, tx));
    expect(await reclaims(draft.orgId)).toBe(false);
    expect(await reclaims(issued.orgId)).toBe(true);
  });

  it("expense categories: largest first, the shares of the total, none is Uncategorized", async () => {
    const o = await org();
    await put(db, o.orgId, {
      kind: "bill",
      net: 5000,
      categoryId: o.categoryIds[0],
    });
    await put(db, o.orgId, {
      kind: "bill",
      net: 30000,
      categoryId: o.categoryIds[1],
    });
    await put(db, o.orgId, { kind: "bill", net: 12000 });
    const other = await org();
    await put(db, other.orgId, {
      kind: "bill",
      net: 100,
      categoryId: other.categoryIds[0],
    });
    const rows = await asApp(db, o.orgId, (tx) =>
      getExpensesByCategory(o.orgId, S, E, tx),
    );
    // 300.00 + 120.00 + 50.00 = 470.00: 63.8 %, 25.5 %, 10.6 %.
    expect(
      rows.map((r) => [r.category, r.total, r.percentage, r.count]),
    ).toEqual([
      ["Cat1", 300, 63.8, 1],
      ["Uncategorized", 120, 25.5, 1],
      ["Cat0", 50, 10.6, 1],
    ]);
    const mine = await asApp(db, other.orgId, (tx) =>
      getExpensesByCategory(other.orgId, S, E, tx),
    );
    expect(mine.map((r) => [r.category, r.total])).toEqual([["Cat0", 1]]);
  });

  it("VAT: only the VAT row counts, a line without one counts at 0%", async () => {
    const o = await org();
    const withStamp = await put(db, o.orgId, {
      kind: "invoice",
      net: 10000,
      vat: 2400,
      contactId: o.contactIds[0],
    });
    const [line] = await db
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, withStamp));
    await db.insert(documentLineTaxes).values({
      orgId: o.orgId,
      documentId: withStamp,
      lineId: line.id,
      taxType: "stamp_duty",
      rate: "1.0000",
      baseAmount: "100.00",
      amount: "1.00",
    });
    await put(db, o.orgId, {
      kind: "invoice",
      net: 5000,
      noVatRow: true,
      contactId: o.contactIds[0],
    });
    const other = await org();
    await put(db, other.orgId, {
      kind: "invoice",
      net: 100,
      contactId: other.contactIds[0],
    });
    const rows = await asApp(db, o.orgId, (tx) =>
      getOutputVat(o.orgId, S, E, tx),
    );
    expect(rows).toEqual([
      { rate: 24, label: "24%", taxableBase: 100, vatAmount: 24 },
      { rate: 0, label: "0%", taxableBase: 50, vatAmount: 0 },
    ]);
    const mine = await asApp(db, other.orgId, (tx) =>
      getOutputVat(other.orgId, S, E, tx),
    );
    expect(mine).toEqual([
      { rate: 0, label: "0%", taxableBase: 1, vatAmount: 0 },
    ]);
  });
});
