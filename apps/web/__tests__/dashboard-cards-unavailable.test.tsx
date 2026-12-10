// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { DashboardClient } from "../app/(app)/dashboard/dashboard-client";
import type { DashboardData } from "@/lib/reports/types";

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("../app/(app)/dashboard/actions", () => ({
  getDashboardData: vi.fn(),
}));

type Outstanding = DashboardData["outstanding"];
type Cards = Pick<
  DashboardData,
  "revenue" | "expenses" | "outstanding" | "netProfit"
>;

const kpi = (value: number, secondary: string) => ({
  value,
  previousValue: null,
  changePercent: null,
  secondary,
});

const WORKING: Cards = {
  revenue: kpi(5500, "1 invoice"),
  expenses: kpi(1200, "1 expense"),
  outstanding: {
    value: 1250,
    previousValue: null,
    changePercent: null,
    count: 3,
    overdueCount: 0,
    overdueTotal: 0,
  } satisfies Outstanding,
  netProfit: {
    value: 4300,
    previousValue: null,
    changePercent: null,
    marginPercent: 78,
  },
};

// The numbers a failed query's zero would produce downstream must stay hidden.
const FAILED = { value: 0, unavailable: true, changePercent: -100 };

function renderCards(overrides: Partial<DashboardData>) {
  const data: DashboardData = {
    period: "month",
    expensesExcludeVat: true,
    comparisonLabel: "vs same dates last year",
    cashFlow: { revenue: [], expenses: [] },
    revenueByClient: [],
    expensesByCategory: [],
    ...WORKING,
    ...overrides,
  } as DashboardData;
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <DashboardClient initialData={data} initialInsights={[]} currency="EUR" />
    </NextIntlClientProvider>,
  );
  // The four cards come in this order; titles also appear in chart headings.
  const [revenue, outstanding, expenses, netProfit] = screen
    .getAllByTestId("kpi-value")
    .map((v) => within(v.closest("div.rounded-2xl") as HTMLElement));
  return { revenue, expenses, outstanding, netProfit };
}

const ERROR = en.dashboard.cardUnavailable;

describe("a dashboard card whose query failed", () => {
  it.each([
    ["revenue", { revenue: { ...WORKING.revenue, ...FAILED } }],
    ["expenses", { expenses: { ...WORKING.expenses, ...FAILED } }],
    ["outstanding", { outstanding: { ...WORKING.outstanding, ...FAILED } }],
    [
      "netProfit",
      { netProfit: { ...WORKING.netProfit, ...FAILED, marginPercent: 100 } },
    ],
  ] as const)("%s shows a dash and the error line, no amount", (name, bad) => {
    const cards = renderCards(bad as Partial<DashboardData>);
    const failed = cards[name];
    expect(failed.getByText(ERROR)).toBeTruthy();
    expect(failed.getByTestId("kpi-value").textContent).toBe("–");
    expect(failed.queryByText(/0[,.]00/)).toBeNull();
    expect(failed.queryByText(/100\.0%|margin/)).toBeNull();
    expect(failed.queryByText(/same dates/)).toBeNull();
    expect(failed.queryByText(/nothing pending|incl\. VAT/)).toBeNull();
    // The other cards still show their figures.
    for (const other of Object.keys(cards).filter((k) => k !== name)) {
      const card = cards[other as keyof typeof cards];
      expect(card.queryByText(ERROR)).toBeNull();
      expect(card.getByTestId("kpi-value").textContent).not.toBe("–");
    }
  });

  it("leaves the three smaller cards one text size", () => {
    const cards = renderCards({
      outstanding: { ...WORKING.outstanding, ...FAILED },
    });
    const size = (c: (typeof cards)["outstanding"]) =>
      (c.getByTestId("kpi-value") as HTMLElement).style.fontSize;
    expect(size(cards.outstanding)).toBe(size(cards.expenses));
    expect(size(cards.expenses)).toBe(size(cards.netProfit));
  });
});

describe("the expenses donut when the expense total failed", () => {
  it("shows the sum of the categories, not a zero", () => {
    renderCards({
      expenses: { ...WORKING.expenses, ...FAILED },
      expensesByCategory: [
        {
          categoryId: "c1",
          category: "Rent",
          total: 700,
          count: 1,
          percentage: 70,
        },
        {
          categoryId: "c2",
          category: "Tools",
          total: 300,
          count: 1,
          percentage: 30,
        },
      ],
    });
    expect(screen.getByTestId("donut-total").getAttribute("title")).toMatch(
      /1[.,\s\u00a0]?000/,
    );
  });
});

describe("dashboard cards when every query worked", () => {
  it("show their amounts and no error line", () => {
    const cards = renderCards({});
    expect(cards.outstanding.getByTestId("kpi-value").textContent).toMatch(
      /1[.,\s\u00a0]?250/,
    );
    expect(cards.outstanding.getByText(/3 pending/)).toBeTruthy();
    for (const card of Object.values(cards)) {
      expect(card.queryByText(ERROR)).toBeNull();
    }
  });
});
