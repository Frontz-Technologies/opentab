// @vitest-environment jsdom
import React from "react";
import { describe, it, expect } from "vitest";
import { render, renderHook, screen } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { ExpenseCategoryDonut } from "../components/reports/charts/expense-category-donut";
import { useCategoryLabel } from "../components/reports/category-label";
import { integrationDescription } from "../app/(app)/settings/integrations/integration-description";

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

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

  it("category label hook translates only the empty categoryId", () => {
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

describe("integration description", () => {
  const mydata = { kind: "mydata", description: "Submits Greek invoices" };
  const tFor = (locale: keyof typeof catalogs) =>
    createTranslator({
      locale,
      messages: catalogs[locale],
      namespace: "settingsIntegrations",
    }) as unknown as Parameters<typeof integrationDescription>[0];

  it.each(["el", "es"] as const)("myDATA description is %s text", (locale) => {
    const text = integrationDescription(tFor(locale), mydata);
    expect(text).toBe(catalogs[locale].settingsIntegrations.mydataDescription);
    expect(text).not.toContain("Submits");
  });

  it("falls back to the provider text without a translation", () => {
    expect(
      integrationDescription(tFor("el"), { kind: "other", description: "X" }),
    ).toBe("X");
  });
});
