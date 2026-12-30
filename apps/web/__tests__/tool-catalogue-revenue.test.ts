import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getRevenue, REVENUE_BASIS } from "@/lib/reports";
import { runCatalogueTool } from "./helpers/tool-catalogue-db";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  addCreditNote,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";
import type { SaleStatus } from "./helpers/sale-rows";

// Today is 2026-07-15. April 2026 is the period under test.
// Counted in April (net of VAT, base currency):
//   04-01 SENT 100 gross with VAT 20 = 80, 04-10 PAID 200, 04-15 SENT 300,
//   04-22 PUBLISHED 600 gross with VAT 120 = 480,
//   04-30 SENT USD 1000 at 0.9 = 900, minus PUBLISHED credit note 50
//   = 80 + 200 + 300 + 480 + 900 - 50 = 1910 over 5 invoices.
// Not counted: 03-31 and 05-01 (outside), draft and cancelled invoices,
// cancelled and draft credit notes, and org B.
const APRIL = { period: "custom", from: "2026-04-01", to: "2026-04-30" };
const APRIL_TOTAL = 1910;
const APRIL_COUNT = 5;

describe("get_revenue_summary", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  const run = (input: unknown, org = ORG_A, now?: string) =>
    runCatalogueTool(
      "get_revenue_summary",
      ctxFor(db, org, now),
      input,
    ) as Promise<Record<string, any>>;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    const c = await addContact(db, ORG_A, "Client");
    const cb = await addContact(db, ORG_B, "Other");
    const inv = (
      issueDate: string,
      status: SaleStatus,
      total: string,
      extra = {},
    ) =>
      addInvoice(db, {
        orgId: ORG_A,
        contactId: c,
        issueDate,
        status,
        total,
        ...extra,
      });
    await inv("2026-03-31", S.SENT, "1000.00");
    await inv("2026-04-01", S.SENT, "100.00", { taxAmount: "20.00" });
    await inv("2026-04-10", S.PAID, "200.00");
    await inv("2026-04-15", S.SENT, "300.00");
    await inv("2026-04-20", S.DRAFT, "400.00");
    await inv("2026-04-21", S.CANCELLED, "500.00");
    await inv("2026-04-22", S.PUBLISHED, "600.00", { taxAmount: "120.00" });
    await inv("2026-04-30", S.SENT, "1000.00", {
      currencyCode: "USD",
      exchangeRate: "0.900000",
    });
    await inv("2026-05-01", S.SENT, "700.00");
    await inv("2025-04-10", S.SENT, "725.00");
    const cn = (issueDate: string, status: SaleStatus, total: string) =>
      addCreditNote(db, {
        orgId: ORG_A,
        contactId: c,
        issueDate,
        status,
        total,
      });
    await cn("2026-04-12", CN.PUBLISHED, "50.00");
    await cn("2026-04-13", CN.CANCELLED, "999.00");
    await cn("2026-04-14", CN.DRAFT, "888.00");
    await addInvoice(db, {
      orgId: ORG_B,
      contactId: cb,
      issueDate: "2026-04-05",
      status: S.SENT,
      total: "5000.00",
    });
  }, 60_000);

  afterAll(async () => {
    await teardown();
  });

  it("matches the report query and the hand-computed total", async () => {
    const out = await run(APRIL);
    const report = await getRevenue(
      ORG_A,
      new Date("2026-04-01T00:00:00Z"),
      new Date("2026-04-30T00:00:00Z"),
      db as never,
    );
    expect(out.total).toBe(report.total);
    expect(out.invoiceCount).toBe(report.count);
    expect(out.total).toBe(APRIL_TOTAL);
    expect(out.invoiceCount).toBe(APRIL_COUNT);
    expect(out.currency).toBe("EUR");
  });

  // The one place that states the VAT assumption: revenue is net of VAT.
  it("assumption: revenue is net, so VAT is excluded", async () => {
    const out = await run(APRIL);
    const gross = 100 + 200 + 300 + 600 + 900 - 50;
    expect(REVENUE_BASIS.amounts).toBe("net_excl_vat");
    expect(out.meta.basis.amounts).toBe(REVENUE_BASIS.amounts);
    expect(out.total).toBe(gross - 20 - 120);
  });

  it("reads the basis from the reports module", async () => {
    const out = await run(APRIL);
    expect(out.meta.basis).toEqual(REVENUE_BASIS);
    expect(out.meta.basis.statuses).toEqual(["sent", "paid", "published"]);
  });

  it("compares with the same dates one year earlier", async () => {
    const out = await run(APRIL);
    expect(out.comparison).toMatchObject({
      start: "2025-04-01",
      end: "2025-04-30",
      total: 725,
      invoiceCount: 1,
      deltaAmount: 1185,
      deltaPercent: 163.4,
    });
  });

  it("gives a null percentage when there is nothing to compare", async () => {
    const out = await run({
      period: "custom",
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(out.total).toBe(700);
    expect(out.comparison.total).toBe(0);
    expect(out.comparison.deltaPercent).toBeNull();
  });

  it("fills every month of the range and sums to the total", async () => {
    const out = await run({ period: "ytd" });
    expect(out.period).toMatchObject({
      start: "2026-01-01",
      end: "2026-07-15",
    });
    expect(out.series.map((s: { month: string }) => s.month)).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
    ]);
    expect(out.series.map((s: { total: number }) => s.total)).toEqual([
      0, 0, 1000, 1910, 700, 0, 0,
    ]);
    expect(out.total).toBe(3610);
  });

  it("includes meta with sources and no sync time", async () => {
    const out = await run(APRIL);
    expect(out.meta.asOfDate).toBe("2026-07-15");
    expect(out.meta.lastSynced).toBeNull();
    expect(out.meta.sources).toHaveLength(1);
    expect(out.meta.sourceCount).toBe(APRIL_COUNT);
  });

  it("returns zeros for an organisation with no data of its own", async () => {
    const out = await run(
      { period: "custom", from: "2026-04-01", to: "2026-04-30" },
      ORG_B,
    );
    expect(out.total).toBe(5000);
    const empty = await run(
      { period: "custom", from: "2024-01-01", to: "2024-01-31" },
      ORG_B,
    );
    expect(empty.total).toBe(0);
    expect(empty.invoiceCount).toBe(0);
  });

  it("rejects a bad range", async () => {
    await expect(
      run({ period: "custom", from: "2026-05-01", to: "2026-04-01" }),
    ).rejects.toThrow(/invalid_input/);
    await expect(
      run({ period: "custom", from: "2016-01-01", to: "2026-04-01" }),
    ).rejects.toThrow(/invalid_input/);
  });
});
