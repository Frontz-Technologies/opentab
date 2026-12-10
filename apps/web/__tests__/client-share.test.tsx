// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { render } from "@testing-library/react";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { RevenueByClientBar } from "../components/reports/charts/revenue-by-client-bar";
import {
  clientShare,
  getRevenueByClient,
  positiveTotalOf,
  withClientShares,
} from "@/lib/reports";
import { topClientInsight } from "@/lib/reports/insights/top-client";
import { runCatalogueTool } from "@/lib/tool-catalogue";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  addCreditNote,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  ORG_A,
  type TestDb,
} from "./helpers/tool-catalogue-db";

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// Alpha 600 and Beta 300 are invoiced; Gamma has only a credit note of 50.
// Revenue is 600 + 300 - 50 = 850, but Gamma has no positive revenue, so the
// base of every share is 600 + 300 = 900:
//   Alpha 600 / 900 = 66.7, Beta 300 / 900 = 33.3, Gamma none.
// Dividing by the revenue instead gives Alpha 70.6 (600 / 850).
describe("client share: dashboard insight, chart and chat tool agree", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  const net = (n: number) => ({ total: n.toFixed(2) });

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    const alpha = await addContact(db, ORG_A, "Alpha");
    const beta = await addContact(db, ORG_A, "Beta");
    const gamma = await addContact(db, ORG_A, "Gamma");
    const base = { orgId: ORG_A, issueDate: "2026-06-10" };
    await addInvoice(db, {
      ...base,
      contactId: alpha,
      contactName: "Alpha",
      status: S.SENT,
      ...net(600),
    });
    await addInvoice(db, {
      ...base,
      contactId: beta,
      contactName: "Beta",
      status: S.SENT,
      ...net(300),
    });
    await addCreditNote(db, {
      ...base,
      contactId: gamma,
      contactName: "Gamma",
      status: CN.PUBLISHED,
      ...net(50),
    });
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("gives Alpha 66.7 and Gamma none in all three", async () => {
    const start = new Date("2026-01-01T00:00:00Z");
    const end = new Date("2026-12-31T00:00:00Z");
    const rows = await getRevenueByClient(ORG_A, start, end, db as never, {
      limit: 10_000,
    });
    expect(rows.map((r) => [r.displayName, r.total])).toEqual([
      ["Alpha", 600],
      ["Beta", 300],
      ["Gamma", -50],
    ]);
    const base = positiveTotalOf(rows.map((r) => r.total));
    expect(base).toBe(900);

    // The chat tool.
    const tool = (await runCatalogueTool(
      "list_top_clients",
      ctxFor(db, ORG_A),
      { period: "this_year" },
    )) as { clients: { name: string; share: number | null }[] };
    expect(tool.clients.map((c) => [c.name, c.share])).toEqual([
      ["Alpha", 66.7],
      ["Beta", 33.3],
      ["Gamma", null],
    ]);

    // The dashboard insight (it only shows a client of 50 % or more).
    const card = topClientInsight({
      revenue: { total: 850, previousTotal: null },
      revenueByClient: rows,
    } as never);
    expect(card?.values).toEqual({ client: "Alpha" });
    expect(card?.percent).toEqual({ percent: 66.7 });

    // The chart legend.
    const { container } = render(
      <NumberFormatProvider value="eu">
        <RevenueByClientBar data={withClientShares(rows, 10)} currency="EUR" />
      </NumberFormatProvider>,
    );
    const legend = container.textContent ?? "";
    expect(legend).toContain("(66,7%)");
    expect(legend).toContain("(33,3%)");
    expect(legend).not.toContain("70.6");
    expect(legend).toMatch(/Gamma[^()]*50,00/);
    expect(legend).not.toMatch(/Gamma[^A-Za-z]*\(/);
  });

  it.each([
    ["eu", "(66,7%)", "(33,3%)"],
    ["us", "(66.7%)", "(33.3%)"],
  ] as const)(
    "legend percentages follow the user's number format (%s)",
    (format, first, second) => {
      const rows = [
        { displayName: "Alpha", total: 600 },
        { displayName: "Beta", total: 300 },
      ];
      const { container } = render(
        <NumberFormatProvider value={format}>
          <RevenueByClientBar
            data={withClientShares(rows, 10)}
            currency="EUR"
          />
        </NumberFormatProvider>,
      );
      const legend = container.textContent ?? "";
      expect(legend).toContain(first);
      expect(legend).toContain(second);
    },
  );

  it("gives no share when nothing is positive", () => {
    expect(positiveTotalOf([-50, 0])).toBe(0);
    expect(clientShare(-50, 0)).toBeNull();
    expect(clientShare(0, 0)).toBeNull();
    expect(
      topClientInsight({
        revenue: { total: -50, previousTotal: null },
        revenueByClient: [
          { contactId: "g", displayName: "Gamma", total: -50, invoiceCount: 0 },
        ],
      } as never),
    ).toBeNull();
  });

  it("shows no insight when total net revenue is not positive", () => {
    // Alpha has a small invoice, Gamma only a larger credit note: net is -200.
    const rows = [
      { contactId: "a", displayName: "Alpha", total: 100, invoiceCount: 1 },
      { contactId: "g", displayName: "Gamma", total: -300, invoiceCount: 0 },
    ];
    expect(
      topClientInsight({
        revenue: { total: -200, previousTotal: null },
        revenueByClient: rows,
      } as never),
    ).toBeNull();
    // Control: with a smaller credit note the net is positive and the card shows.
    expect(
      topClientInsight({
        revenue: { total: 50, previousTotal: null },
        revenueByClient: [rows[0], { ...rows[1], total: -50 }],
      } as never)?.percent,
    ).toEqual({ percent: 100 });
  });
});
