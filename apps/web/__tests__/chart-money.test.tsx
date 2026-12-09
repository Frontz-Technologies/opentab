// @vitest-environment jsdom
import React from "react";
import { describe, it, expect } from "vitest";
import { render, renderHook, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { ExpenseCategoryDonut } from "../components/reports/charts/expense-category-donut";
import { RevenueByClientBar } from "../components/reports/charts/revenue-by-client-bar";
import { useChartMoney } from "../components/reports/charts/use-chart-money";

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function UsFormat({ children }: { children: React.ReactNode }) {
  return <NumberFormatProvider value="us">{children}</NumberFormatProvider>;
}

describe("chart money", () => {
  it("donut centre and legend use the org currency and the user's format", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <NumberFormatProvider value="us">
          <ExpenseCategoryDonut
            currency="USD"
            totalExpenses={1234.5}
            data={[
              {
                categoryId: "c1",
                category: "Rent",
                total: 1234.5,
                percentage: 100,
              },
            ]}
          />
        </NumberFormatProvider>
      </NextIntlClientProvider>,
    );
    expect(screen.getAllByText(/\$1,234\.50/).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain("€");
  });

  it("donut centre shortens a long total so it fits the ring", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <NumberFormatProvider value="eu">
          <ExpenseCategoryDonut
            currency="GBP"
            totalExpenses={12209792.28}
            data={[
              {
                categoryId: "c1",
                category: "Rent",
                total: 12209792.28,
                percentage: 100,
              },
            ]}
          />
        </NumberFormatProvider>
      </NextIntlClientProvider>,
    );
    const centre = screen.getByTestId("donut-total");
    expect(centre.textContent).toBe("£12,2M");
    expect(centre.getAttribute("title")).toBe("£12.209.792,28");
  });

  it("client bar legend uses the org currency and the user's format", () => {
    render(
      <NumberFormatProvider value="eu">
        <RevenueByClientBar
          currency="GBP"
          data={[{ displayName: "Acme", total: 1234.5 }]}
          positiveTotal={1234.5}
        />
      </NumberFormatProvider>,
    );
    expect(screen.getByText(/Acme £1\.234,50/)).toBeTruthy();
  });

  it("the helper formats in full and short", () => {
    const { result } = renderHook(() => useChartMoney("USD"), {
      wrapper: UsFormat,
    });
    expect(result.current.full(1234.5)).toBe("$1,234.50");
    expect(result.current.axis(12500)).toBe("$12.5K");
    // Short enough for a narrow axis, whatever the currency symbol.
    expect(result.current.axis(8000)).toBe("$8K");
  });
});
