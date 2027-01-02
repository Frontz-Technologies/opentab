import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import {
  getOutstanding,
  getRevenue,
  getRevenueByClient,
  listOutstandingInvoices,
} from "@/lib/reports/queries";
import {
  docScope,
  docNet,
  revenueCounts,
  signSql,
} from "@/lib/reports/document-sql";
import { asApp } from "../books/writer-fixtures";
import type { Business } from "./business-gen";
import { createOrg, seedBusiness } from "./seed-business";

// What the report queries count, read as opentab_app.

const D = (s: string) => new Date(`${s}T00:00:00Z`);
const RANGES = [
  [D("2025-12-31"), D("2026-05-31")],
  [D("2026-01-01"), D("2026-03-31")],
  [D("2026-04-01"), D("2026-04-01")],
] as const;
const TODAY = "2026-04-15";
describe("reports read the document tables", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let n = 0;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  afterAll(async () => teardown());

  async function org(biz: Business, vat: boolean | null) {
    const o = await createOrg(db, `rd${++n}`, vat);
    await seedBusiness(db, o, biz);
    return o.orgId;
  }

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
      true,
    );
    expect(await revenue(id)).toEqual({ total: 75, count: 1 });
  });

  it("a void invoice counts once, with its credit, only when the credit covers it", async () => {
    const covered = await org(
      lit({ invoices: [inv(1, "void")], credits: [credit(1, 1, "issued")] }),
      true,
    );
    const partly = await org(
      lit({
        invoices: [inv(1, "void")],
        credits: [credit(1, 1, "issued", 4000)],
      }),
      true,
    );
    const draftCredit = await org(
      lit({ invoices: [inv(1, "void")], credits: [credit(1, 1, "draft")] }),
      true,
    );
    expect(await revenue(covered)).toEqual({ total: 0, count: 1 });
    expect(await revenue(partly)).toEqual({ total: 0, count: 0 });
    expect(await revenue(draftCredit)).toEqual({ total: 0, count: 0 });
  });

  it("foreign currency is converted and another organisation is never read", async () => {
    const usd = { ...inv(1, "issued"), currency: "USD" as const };
    const mine = await org(lit({ invoices: [usd] }), true);
    const other = await org(lit({ invoices: [inv(1, "issued", 50000)] }), true);
    const empty = await org(lit({}), true);
    expect(await revenue(mine)).toEqual({ total: 90, count: 1 });
    expect(await revenue(other)).toEqual({ total: 500, count: 1 });
    expect(await revenue(empty)).toEqual({ total: 0, count: 0 });
    // The owner role skips row-level security: the query's own organisation filter must hold.
    const asOwner = (id: string) =>
      getRevenue(id, RANGES[0][0], RANGES[0][1], db as unknown as Db);
    expect(await asOwner(mine)).toEqual({ total: 90, count: 1 });
    expect(await asOwner(empty)).toEqual({ total: 0, count: 0 });
  });

  it("the client page is cut after each client's invoices are summed", async () => {
    // C0 30.00, C1 20.00, C2 10.00 + 25.00: the top two are C2, C0.
    const c = await org(
      lit({
        invoices: [
          { ...inv(1, "issued", 3000), contact: 0 },
          { ...inv(2, "issued", 2000), contact: 1 },
          { ...inv(3, "issued", 1000), contact: 2 },
          { ...inv(4, "issued", 2500), contact: 2 },
        ],
      }),
      true,
    );
    const top = await asApp(db, c, async (tx) =>
      (
        await getRevenueByClient(c, RANGES[0][0], RANGES[0][1], tx, {
          limit: 2,
        })
      ).map((r) => [r.displayName, r.total]),
    );
    expect(top).toEqual([
      ["C2", 35],
      ["C0", 30],
    ]);
  });

  it("the owed list pages in due date order", async () => {
    const id = await org(
      lit({
        invoices: [1, 2, 3, 4, 5, 6].map((k) => ({
          ...inv(k, "issued"),
          due: `2026-03-0${k}`,
        })),
      }),
      true,
    );
    const page = (limit: number, offset: number) =>
      asApp(db, id, (tx) =>
        listOutstandingInvoices(
          id,
          { today: TODAY, filter: "all", limit, offset },
          tx,
        ),
      );
    const mid = await page(2, 3);
    expect(mid.rows.map((r) => r.invoiceNumber)).toEqual(["INV-4", "INV-5"]);
    expect(mid.total).toBe(6);
    const last = await page(5, 5);
    expect(last.rows.map((r) => r.invoiceNumber)).toEqual(["INV-6"]);
  });

  it("only issued invoices and debit notes are owed: no draft, void invoice or credit note", async () => {
    const id = await org(
      lit({
        invoices: [inv(1, "issued"), inv(2, "draft"), inv(3, "void")],
        credits: [credit(1, null, "issued"), credit(2, null, "draft")],
      }),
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
        tax_inclusive_total, payable_total, number_key)
      SELECT ${o.orgId}, 'invoice', 'sale', '380', 'manual', 'opentab', 'issued', 'B-' || g, ${o.contactIds[0]},
        DATE '2026-01-01' + (g % 300), 'EUR', 1, 'recorded', 10, 10, 10, 10, 'B-' || g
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
