import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { quoteFigures } from "@/lib/books/quote-figures";

const line = (unitPrice: string, taxRate: string, quantity = "1") => ({
  quantity,
  unitPrice,
  taxRate,
});
// Amounts are hand-computed to the cent, rounding half up.
const totals = (lines: ReturnType<typeof line>[], inclusive = false) =>
  quoteFigures(lines, inclusive, "EUR").totals;

describe("what a form shows", () => {
  it.each([
    ["42.50", "21.00", "8.93", "51.43"],
    ["42.49", "21.00", "8.92", "51.41"],
    ["0.50", "1.00", "0.01", "0.51"],
    ["2.675", "0", "0.00", "2.68"],
    [".5", "24", "0.12", "0.62"],
  ])("%s at %s%% has VAT %s and total %s", (price, rate, tax, total) => {
    expect(totals([line(price, rate)])).toMatchObject({
      taxAmount: tax,
      total,
    });
  });

  it("rounds VAT once per rate, as the books store it", () => {
    const three = [1, 2, 3].map(() => line("42.50", "21"));
    // 127.50 x 21% = 26.775, where rounding each line would give 26.79.
    expect(totals(three)).toEqual({
      subtotal: "127.50",
      taxAmount: "26.78",
      total: "154.28",
    });
  });

  it("splits prices that include VAT", () => {
    expect(totals([line("62.00", "24", "2"), line("6.36", "6")], true)).toEqual(
      { subtotal: "106.00", taxAmount: "24.36", total: "130.36" },
    );
  });

  it("rounds the gross of a price that includes VAT before splitting", () => {
    // 0.5 x 0.15 = 0.075, a gross of 0.08.
    expect(totals([line("0.15", "24", "0.5")], true)).toEqual({
      subtotal: "0.06",
      taxAmount: "0.02",
      total: "0.08",
    });
  });

  it("keeps two decimals for a currency with three, as the books do", () => {
    expect(quoteFigures([line("1.235", "5")], false, "KWD").totals).toEqual({
      subtotal: "1.24",
      taxAmount: "0.06",
      total: "1.30",
    });
  });

  it("previews with two decimals while no currency is chosen", () => {
    expect(quoteFigures([line("10.005", "0")], false, "").totals.total).toBe(
      "10.01",
    );
  });

  it("keeps two decimals for a currency it does not know", () => {
    expect(quoteFigures([line("10", "24")], false, "XBT").totals.total).toBe(
      "12.40",
    );
    expect(quoteFigures([line("10.5", "0")], false, "JPY").totals.total).toBe(
      "11.00",
    );
  });
});

describe("lines and totals", () => {
  const cents = (s: string) => Math.round(Number(s) * 100);
  const hundredths = fc.integer({ min: 0, max: 1_000_000 }).map((n) => n / 100);
  const lineArb = fc.record({
    quantity: hundredths.map(String),
    unitPrice: hundredths.map(String),
    taxRate: fc.constantFrom("0", "6", "13", "21", "24"),
  });

  it("add up, whether prices include VAT or not", () => {
    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        (items, inclusive) => {
          const { lines, totals: sum } = quoteFigures(items, inclusive, "EUR");
          const of = (pick: (l: (typeof lines)[number]) => string) =>
            lines.reduce((all, l) => all + cents(pick(l)), 0);
          expect(
            of((l) => l.taxAmount),
            "line VAT adds up",
          ).toBe(cents(sum.taxAmount));
          expect(
            of((l) => l.lineTotal),
            "line totals add up",
          ).toBe(cents(sum.total));
          expect(cents(sum.subtotal) + cents(sum.taxAmount), "net + VAT").toBe(
            cents(sum.total),
          );
        },
      ),
      { seed: 731731, numRuns: 500 },
    );
  });
});
