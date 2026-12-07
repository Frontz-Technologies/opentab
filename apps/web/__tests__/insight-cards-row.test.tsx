// @vitest-environment jsdom
import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { InsightCardsRow } from "../components/reports/insight-cards-row";
import { generateInsights } from "../lib/reports/insights";
import type { InsightContext } from "../lib/reports/insights/types";

const ctx: InsightContext = {
  revenue: { total: 12000, previousTotal: 10000 },
  expenses: { total: 0, previousTotal: null, byCategory: [] },
  outstanding: { total: 2000, overdueTotal: 1234.5, overdueCount: 2 },
  revenueByClient: [],
  countryCode: null,
  currency: "USD",
  vatRegistered: true,
  period: "month",
  today: "2026-12-10",
  periodUnfinished: false,
};

function show(locale: string, messages: object, numberFormat = "us") {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <NumberFormatProvider value={numberFormat}>
        <InsightCardsRow insights={generateInsights(ctx)} />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );
}

describe("InsightCardsRow", () => {
  it("names the overdue amount in the organisation's currency", () => {
    show("en", en);
    expect(screen.getByText("$1,234.50 is past due.")).toBeTruthy();
    expect(screen.getByText("2 overdue invoices")).toBeTruthy();
    expect(screen.queryByText(/€/)).toBeNull();
  });

  it.each([
    ["us", "20.0%"],
    ["eu", "20,0%"],
  ])("writes the revenue change in the %s number format", (format, text) => {
    show("en", en, format);
    expect(
      screen.getByText(new RegExp(`changed by ${text} compared`)),
    ).toBeTruthy();
  });

  it("formats the amount in the user's number format", () => {
    show("en", en, "eu");
    expect(screen.getByText("$1.234,50 is past due.")).toBeTruthy();
  });

  it.each([
    ["el", el, "2 εκπρόθεσμα τιμολόγια", "Προβολή εκπρόθεσμων"],
    ["es", es, "2 facturas vencidas", "Ver vencidas"],
  ])("reads in %s", (locale, messages, title, action) => {
    show(locale, messages);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(action)).toBeTruthy();
    expect(screen.queryByText(/overdue/i)).toBeNull();
    expect(screen.queryByText(/Revenue/)).toBeNull();
  });
});
