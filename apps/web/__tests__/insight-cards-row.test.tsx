// @vitest-environment jsdom
import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import type { NumberFormat } from "@/lib/validation/money";
import { InsightCardsRow } from "../components/reports/insight-cards-row";
import { generateInsights } from "../lib/reports/insights";
import type { InsightContext } from "../lib/reports/insights/types";

const ctx: InsightContext = {
  revenue: { total: 12000, previousTotal: 10000 },
  expenses: { total: 0, previousTotal: null, byCategory: [] },
  outstanding: { total: 2000, overdueTotal: 1234.5, overdueCount: 2 },
  revenueByClient: [],
  countryCode: "CH",
  currency: "USD",
  vatRegistered: true,
  period: "month",
  today: "2026-12-10",
  periodUnfinished: false,
  vat: null,
};

function show(
  locale: string,
  messages: object,
  numberFormat = "us",
  vat: InsightContext["vat"] = null,
) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <NumberFormatProvider value={numberFormat as NumberFormat}>
        <InsightCardsRow
          insights={generateInsights({ ...ctx, countryCode: "GR", vat })}
        />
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
  // [locale, messages, number format, month names (in a sentence, at the
  // start), then the title and text for a month and for a quarter]
  const names = {
    en: { month: "December", head: "November" },
    el: { month: "Δεκεμβρίου", head: "Νοέμβριος" },
    es: { month: "diciembre", head: "Noviembre" },
  } as const;
  it.each([
    [
      "en",
      en,
      "us",
      "VAT to pay for December so far: €310.00",
      "November: €1,240.00 to pay. This period ends in 10 days.",
      "VAT to pay for Q4 2026 so far: €310.00",
      "Q3 2026: €1,240.00 to pay. This period ends in 10 days.",
    ],
    [
      "el",
      el,
      "eu",
      "ΦΠΑ προς πληρωμή Δεκεμβρίου μέχρι τώρα: €310,00",
      "Νοέμβριος: €1.240,00 προς πληρωμή. Η περίοδος λήγει σε 10 ημέρες.",
      "ΦΠΑ προς πληρωμή Δ΄ τριμήνου 2026 μέχρι τώρα: €310,00",
      "Γ΄ τρίμηνο 2026: €1.240,00 προς πληρωμή. Η περίοδος λήγει σε 10 ημέρες.",
    ],
    [
      "es",
      es,
      "eu",
      "IVA a pagar de diciembre hasta ahora: €310,00",
      "Noviembre: €1.240,00 a pagar. Este periodo termina en 10 días.",
      "IVA a pagar del 4.º trimestre de 2026 hasta ahora: €310,00",
      "3.º trimestre de 2026: €1.240,00 a pagar. Este periodo termina en 10 días.",
    ],
  ])(
    "writes the VAT card in %s, for a month and for a quarter",
    (locale, messages, format, title, text, qTitle, qText) => {
      const n = names[locale as keyof typeof names];
      const part = (
        net: number,
        quarter: number,
        month: string,
        head: string,
      ) => ({
        net,
        year: 2026,
        quarter,
        month,
        monthHead: head,
      });
      const first = show(locale, messages, format, {
        kind: "monthly",
        currency: "EUR",
        current: part(310, 4, n.month, n.month),
        previous: part(1240, 4, n.month, n.head),
        daysLeft: 10,
      });
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.getByText(text)).toBeTruthy();
      first.unmount();
      show(locale, messages, format, {
        kind: "quarterly",
        currency: "EUR",
        current: part(310, 4, n.month, n.month),
        previous: part(1240, 3, n.month, n.head),
        daysLeft: 10,
      });
      expect(screen.getByText(qTitle)).toBeTruthy();
      expect(screen.getByText(qText)).toBeTruthy();
    },
  );

  it("says the last day and a credit", () => {
    const part = (net: number, quarter: number) => ({
      net,
      year: 2026,
      quarter,
      month: "December",
      monthHead: "December",
    });
    show("en", en, "us", {
      kind: "quarterly",
      currency: "EUR",
      current: part(-50, 4),
      previous: part(-20, 3),
      daysLeft: 0,
    });
    expect(
      screen.getByText("VAT credit for Q4 2026 so far: €50.00"),
    ).toBeTruthy();
    expect(
      screen.getByText("Q3 2026: €20.00 credit. This period ends today."),
    ).toBeTruthy();
  });
});
