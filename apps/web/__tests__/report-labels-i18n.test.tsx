// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, renderHook, screen } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { ExpenseCategoryDonut } from "../components/reports/charts/expense-category-donut";
import { PnlClient } from "../app/(app)/reports/pnl/pnl-client";
import { useCategoryLabel } from "../components/reports/use-category-label";
import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";
import { integrationDescription } from "../app/(app)/settings/integrations/integration-description";

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock("../app/(app)/reports/actions", () => ({
  getPnlReport: vi.fn(async () => ({
    ok: true,
    data: {
      revenue: { total: 0, byClient: [], byPeriod: [] },
      expenses: {
        total: 100,
        byCategory: [
          {
            categoryId: "",
            category: "Uncategorized",
            total: 100,
            count: 1,
            percentage: 100,
          },
        ],
      },
      netProfit: -100,
      profitMargin: 0,
      expensesExcludeVat: true,
      comparison: {
        revenueChange: null,
        expenseChange: null,
        profitChange: null,
        periodRunning: false,
      },
    },
  })),
  exportPnlCsv: vi.fn(),
  resolveReportPeriod: vi.fn(),
}));

const catalogs = { en, el, es } as const;

function wrap(locale: keyof typeof catalogs) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={catalogs[locale]}>
        <NumberFormatProvider value="eu">{children}</NumberFormatProvider>
      </NextIntlClientProvider>
    );
  };
}

const rows = [
  { categoryId: "", category: "Uncategorized", total: 80, percentage: 80 },
  { categoryId: "c1", category: "Rent", total: 20, percentage: 20 },
];

describe.each([
  ["el", "Χωρίς κατηγορία", "Σύνολο"],
  ["es", "Sin categoría", "Total"],
] as const)("expense donut in %s", (locale, uncategorized, total) => {
  it("shows translated Uncategorized and Total", () => {
    const Wrapper = wrap(locale);
    render(
      <Wrapper>
        <ExpenseCategoryDonut data={rows} totalExpenses={100} currency="EUR" />
      </Wrapper>,
    );
    expect(screen.getByText(new RegExp(uncategorized))).toBeTruthy();
    expect(screen.getByText(total)).toBeTruthy();
    expect(document.body.textContent).not.toContain("Uncategorized");
    expect(screen.getByText(/Rent/)).toBeTruthy();
  });

  it("shows the translated label only for the row with no category", () => {
    const { result } = renderHook(() => useCategoryLabel(), {
      wrapper: wrap(locale),
    });
    expect(result.current(rows[0])).toBe(uncategorized);
    expect(result.current(rows[1])).toBe("Rent");
    // A real category that happens to be called "Uncategorized" is untouched.
    expect(
      result.current({ categoryId: "c2", category: "Uncategorized" }),
    ).toBe("Uncategorized");
  });
});

describe("P&L expense table in el", () => {
  it("shows the translated Uncategorized row", async () => {
    const Wrapper = wrap("el");
    const { container } = render(
      <Wrapper>
        <PnlClient
          defaultStart="2026-01-01"
          defaultEnd="2026-01-31"
          currency="EUR"
        />
      </Wrapper>,
    );
    await screen.findAllByText(/Χωρίς κατηγορία/);
    const cell = Array.from(container.querySelectorAll("td")).find(
      (td) => td.textContent === "Χωρίς κατηγορία",
    );
    expect(cell).toBeTruthy();
    expect(document.body.textContent).not.toContain("Uncategorized");
  });
});

describe("integration description", () => {
  const mydata = MydataIntegration;
  const tFor = (locale: keyof typeof catalogs) =>
    createTranslator({
      locale,
      messages: catalogs[locale],
      namespace: "settingsIntegrations",
    }) as unknown as Parameters<typeof integrationDescription>[0];

  it.each(["el", "es"] as const)(
    "shows the myDATA card description in %s",
    (locale) => {
      const text = integrationDescription(tFor(locale), mydata);
      expect(text).toBe(
        catalogs[locale].settingsIntegrations.mydataDescription,
      );
      expect(text).not.toBe(mydata.description);
    },
  );

  it("falls back to the provider text without a translation", () => {
    expect(
      integrationDescription(tFor("el"), { kind: "other", description: "X" }),
    ).toBe("X");
  });
});
