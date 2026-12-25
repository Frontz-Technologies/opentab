import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import {
  getExpenseTotal,
  getExpensesByCategory,
  getExpensesByPeriod,
  getInputVat,
  getOutputVat,
  getOutstanding,
  getOutstandingAgeing,
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
  listOutstandingInvoices,
} from "@/lib/reports/queries";
import { resolveReclaimsVat } from "@/lib/reports/vat-status";
import {
  docScope,
  docNet,
  revenueCounts,
  signSql,
} from "@/lib/reports/document-sql";
import { asApp } from "../books/writer-fixtures";
import { genBusiness, type Business } from "./business-gen";
import { createOrg, seedBusiness, type Place } from "./seed-business";

// The same business written into the old tables, into `document`, and split over both,
// read as opentab_app: every reader gives the same numbers.

const D = (s: string) => new Date(`${s}T00:00:00Z`);
const RANGES = [
  [D("2025-12-31"), D("2026-05-31")],
  [D("2026-01-01"), D("2026-03-31")],
  [D("2026-04-01"), D("2026-04-01")],
] as const;
const TODAY = "2026-04-15";
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const byName = <
  T extends { displayName?: string; category?: string; contactName?: string },
>(
  rows: T[],
) =>
  [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

// Everything the readers say about one organisation, without ids.
async function snapshot(
  db: Awaited<ReturnType<typeof createTestDb>>["db"],
  orgId: string,
) {
  return asApp(db, orgId, async (tx: Db) => {
    const out: Record<string, unknown> = {
      reclaims: await resolveReclaimsVat(orgId, tx),
      outstanding: await getOutstanding(orgId, tx, { today: TODAY }),
      ageing: await getOutstandingAgeing(orgId, TODAY, tx),
      list: (
        await listOutstandingInvoices(
          orgId,
          { today: TODAY, filter: "all", limit: 100, offset: 0 },
          tx,
        )
      ).rows
        .map(({ id: _i, contactId: _c, ...r }) => r)
        .sort((a, b) =>
          (a.invoiceNumber ?? "").localeCompare(b.invoiceNumber ?? ""),
        ),
    };
    for (const [i, [s, e]] of RANGES.entries()) {
      out[`revenue${i}`] = await getRevenue(orgId, s, e, tx);
      out[`clients${i}`] = byName(
        (await getRevenueByClient(orgId, s, e, tx)).map(
          ({ contactId: _c, ...r }) => r,
        ),
      );
      out[`revPeriod${i}`] = await getRevenueByPeriod(orgId, s, e, "month", tx);
      out[`expTotal${i}`] = await getExpenseTotal(orgId, s, e, tx);
      out[`cats${i}`] = byName(
        (await getExpensesByCategory(orgId, s, e, tx)).map(
          ({ categoryId: _c, ...r }) => r,
        ),
      );
      out[`expPeriod${i}`] = await getExpensesByPeriod(
        orgId,
        s,
        e,
        "month",
        tx,
      );
      out[`outVat${i}`] = await getOutputVat(orgId, s, e, tx);
      out[`inVat${i}`] = await getInputVat(orgId, s, e, tx);
    }
    return JSON.parse(
      JSON.stringify(out, (_k, v) => (typeof v === "number" ? r4(v) : v)),
    );
  });
}

describe("reports read the document tables", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let n = 0;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  afterAll(async () => teardown());

  async function org(
    biz: Business,
    store: "old" | "new" | Place,
    vat: boolean | null,
  ) {
    const o = await createOrg(db, `rd${++n}`, vat);
    await seedBusiness(db, o, biz, store);
    return o.orgId;
  }

  it("old tables, document and a split of both give the same numbers", async () => {
    let compared = 0;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 1_000_000 }), async (seed) => {
        const biz = genBusiness(seed);
        const vat = [true, false, null][seed % 3];
        const split: Place = (kind, key) => (key % 2 === 0 ? "old" : "new");
        // A credit follows its invoice, so the split never cuts a link.
        const a = await org(biz, "old", vat);
        const b = await org(biz, "new", vat);
        const c = await org(biz, split, vat);
        const expected = await snapshot(db, a);
        expect(await snapshot(db, b)).toEqual(expected);
        expect(await snapshot(db, c)).toEqual(expected);
        compared++;
      }),
      { numRuns: 12 },
    );
    expect(compared).toBe(12);
  }, 300_000);

  const lit = (over: Partial<Business>): Business => ({
    invoices: [],
    credits: [],
    bills: [],
    supplierCredits: [],
    ...over,
  });
  const inv = (
    key: number,
    status: "draft" | "issued" | "void",
    net = 10000,
  ) => ({
    key,
    contact: 0 as const,
    date: "2026-02-15",
    due: "2026-03-01",
    currency: "EUR" as const,
    status,
    deleted: false,
    lines: [{ net, rate: 24 as const }],
    paidCents: 0,
    withholdingCents: 0,
  });
  const credit = (
    key: number,
    invoiceKey: number | null,
    status: "draft" | "issued" | "void",
    net = 10000,
  ) => ({
    key,
    invoiceKey,
    date: "2026-02-20",
    status,
    lines: [{ net, rate: 24 as const }],
  });
  const revenue = async (orgId: string) =>
    asApp(db, orgId, (tx) => getRevenue(orgId, RANGES[0][0], RANGES[0][1], tx));

  it("a credit subtracts, a draft and a deleted draft count for nothing", async () => {
    const id = await org(
      lit({
        invoices: [
          inv(1, "issued"),
          inv(2, "draft"),
          { ...inv(3, "draft"), deleted: true },
        ],
        credits: [
          credit(1, null, "issued", 2500),
          credit(2, null, "draft"),
          credit(3, null, "void"),
        ],
      }),
      "new",
      true,
    );
    expect(await revenue(id)).toEqual({ total: 75, count: 1 });
  });

  it("a void invoice counts once, with its credit, only when the credit covers it", async () => {
    const covered = await org(
      lit({ invoices: [inv(1, "void")], credits: [credit(1, 1, "issued")] }),
      "new",
      true,
    );
    const partly = await org(
      lit({
        invoices: [inv(1, "void")],
        credits: [credit(1, 1, "issued", 4000)],
      }),
      "new",
      true,
    );
    const draftCredit = await org(
      lit({ invoices: [inv(1, "void")], credits: [credit(1, 1, "draft")] }),
      "new",
      true,
    );
    expect(await revenue(covered)).toEqual({ total: 0, count: 1 });
    expect(await revenue(partly)).toEqual({ total: 0, count: 0 });
    expect(await revenue(draftCredit)).toEqual({ total: 0, count: 0 });
  });

  it("foreign currency is converted and another organisation is never read", async () => {
    const usd = { ...inv(1, "issued"), currency: "USD" as const };
    const mine = await org(lit({ invoices: [usd] }), "new", true);
    const other = await org(
      lit({ invoices: [inv(1, "issued", 50000)] }),
      "new",
      true,
    );
    const empty = await org(lit({}), "new", true);
    expect(await revenue(mine)).toEqual({ total: 90, count: 1 });
    expect(await revenue(other)).toEqual({ total: 500, count: 1 });
    expect(await revenue(empty)).toEqual({ total: 0, count: 0 });
    // The owner role skips row-level security: the query's own organisation filter must hold.
    const asOwner = (id: string) =>
      getRevenue(id, RANGES[0][0], RANGES[0][1], db as unknown as Db);
    expect(await asOwner(mine)).toEqual({ total: 90, count: 1 });
    expect(await asOwner(empty)).toEqual({ total: 0, count: 0 });
  });

  it("the client page cut is taken after both stores are summed", async () => {
    // Old table: C0 30.00, C1 20.00, C2 10.00. `document`: C2 25.00 more, so C2 is 35.00
    // and the top two are C2, C0: a cut of the old rows to two would lose C2.
    const biz = lit({
      invoices: [
        { ...inv(1, "issued", 3000), contact: 0 },
        { ...inv(2, "issued", 2000), contact: 1 },
        { ...inv(3, "issued", 1000), contact: 2 },
        { ...inv(4, "issued", 2500), contact: 2 },
      ],
    });
    const split: Place = (_k, key) => (key === 4 ? "new" : "old");
    const c = await org(biz, split, true);
    const top = asApp(db, c, async (tx) =>
      (
        await getRevenueByClient(c, RANGES[0][0], RANGES[0][1], tx, {
          limit: 2,
        })
      ).map((r) => [r.displayName, r.total]),
    );
    expect(await top).toEqual([
      ["C2", 35],
      ["C0", 30],
    ]);
  });

  it("the owed list is cut after both stores are merged", async () => {
    const biz = lit({
      invoices: [1, 2, 3, 4, 5, 6].map((k) => ({
        ...inv(k, "issued"),
        due: `2026-03-0${k}`,
      })),
    });
    // Invoices 1-3 in the old table, 4-6 in `document`: a page can start in the middle of the old rows.
    const split: Place = (_k, key) => (key <= 3 ? "old" : "new");
    const page = async (id: string, limit: number, offset: number) =>
      asApp(db, id, (tx) =>
        listOutstandingInvoices(
          id,
          { today: TODAY, filter: "all", limit, offset },
          tx,
        ),
      );
    for (const store of ["old", split] as const) {
      const id = await org(biz, store, true);
      const mid = await page(id, 2, 3);
      // Due dates 03-01 .. 03-06 in order: the page after three rows holds INV-4 and INV-5.
      expect(mid.rows.map((r) => r.invoiceNumber)).toEqual(["INV-4", "INV-5"]);
      expect(mid.total).toBe(6);
      const last = await page(id, 5, 5);
      expect(last.rows.map((r) => r.invoiceNumber)).toEqual(["INV-6"]);
    }
  });

  it("only issued invoices and debit notes are owed: no draft, void invoice or credit note", async () => {
    const id = await org(
      lit({
        invoices: [inv(1, "issued"), inv(2, "draft"), inv(3, "void")],
        credits: [credit(1, null, "issued"), credit(2, null, "draft")],
      }),
      "new",
      true,
    );
    const owed = await asApp(db, id, (tx) =>
      getOutstanding(id, tx, { today: TODAY }),
    );
    expect(owed).toMatchObject({ count: 1, total: 124 });
    const list = await asApp(db, id, (tx) =>
      listOutstandingInvoices(
        id,
        { today: TODAY, filter: "all", limit: 10, offset: 0 },
        tx,
      ),
    );
    expect(list.rows.map((r) => r.invoiceNumber)).toEqual(["INV-1"]);
  });

  it("uses an index on 20,000 documents", async () => {
    const o = await createOrg(db, `big${++n}`, true);
    await db.execute(sql`
      INSERT INTO document (org_id, kind, direction, type_code, origin, issuer, status, number, contact_id,
        issue_date, currency_code, exchange_rate, amounts_mode, line_net_total, tax_exclusive_total,
        tax_inclusive_total, payable_total)
      SELECT ${o.orgId}, 'invoice', 'sale', '380', 'manual', 'opentab', 'issued', 'B-' || g, ${o.contactIds[0]},
        DATE '2026-01-01' + (g % 300), 'EUR', 1, 'recorded', 10, 10, 10, 10
      FROM generate_series(1, 20000) g`);
    await db.execute(sql`ANALYZE document`);
    const plan = await asApp(db, o.orgId, async (tx) =>
      tx.execute(sql`EXPLAIN SELECT COALESCE(SUM(${signSql(o.orgId)} * ${docNet}), 0)
        FROM document d
        WHERE ${docScope("sale", o.orgId, "2026-02-01", "2026-02-10")} AND ${revenueCounts(o.orgId)}`),
    );
    const text = JSON.stringify(plan);
    expect(text).toMatch(/document_org_(direction_date|kind_status)_idx/);
    expect(text).not.toMatch(/Seq Scan on document/);
  }, 120_000);
});
