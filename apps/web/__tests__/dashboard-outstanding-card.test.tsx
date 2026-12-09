// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { DashboardClient } from "../app/(app)/dashboard/dashboard-client";
import type { DashboardData } from "@/lib/reports/types";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("../app/(app)/dashboard/actions", () => ({
  getDashboardData: vi.fn(),
}));

type Outstanding = DashboardData["outstanding"];

function makeData(outstanding: Outstanding): DashboardData {
  return {
    period: "month",
    expensesExcludeVat: true,
    comparisonLabel: null,
    cashFlow: { revenue: [], expenses: [] },
    revenueByClient: [],
    expensesByCategory: [],
    revenue: {
      value: 500,
      previousValue: null,
      changePercent: null,
      secondary: "1 invoice",
    },
    expenses: {
      value: 100,
      previousValue: null,
      changePercent: null,
      secondary: "1 expense",
    },
    netProfit: {
      value: 400,
      previousValue: null,
      changePercent: null,
      marginPercent: 80,
    },
    outstanding,
  };
}

function renderCard(outstanding: Outstanding) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <DashboardClient
        initialData={makeData(outstanding)}
        initialInsights={[]}
        currency="EUR"
      />
    </NextIntlClientProvider>,
  );
  return screen.getByText("Outstanding").closest("div.rounded-2xl")!;
}

describe("Outstanding card", () => {
  it("shows the error line and no amount when the query failed", () => {
    const card = renderCard({
      value: 0,
      previousValue: null,
      changePercent: null,
      count: 0,
      overdueCount: 0,
      overdueTotal: 0,
      unavailable: true,
    });

    expect(
      within(card as HTMLElement).getByText(
        en.dashboard.outstandingUnavailable,
      ),
    ).toBeTruthy();
    expect(
      within(card as HTMLElement).getByTestId("kpi-value").textContent,
    ).toBe("–");
    expect(card.textContent).not.toContain("nothing pending");
    expect(card.textContent).not.toContain("incl. VAT");
    expect(card.textContent).not.toMatch(/0[,.]00/);
  });

  it("shows the amount when the query worked", () => {
    const card = renderCard({
      value: 1250,
      previousValue: null,
      changePercent: null,
      count: 3,
      overdueCount: 0,
      overdueTotal: 0,
    });

    expect(
      within(card as HTMLElement).getByTestId("kpi-value").textContent,
    ).toMatch(/1[.,\s ]?250/);
    expect(card.textContent).toContain("3 pending");
    expect(card.textContent).not.toContain(en.dashboard.outstandingUnavailable);
  });
});
