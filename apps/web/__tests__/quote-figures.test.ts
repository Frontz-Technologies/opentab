import { describe, it, expect } from "vitest";
import { quoteFigures } from "@/lib/books/quote-figures";
import { computeDocument } from "@/lib/books/totals";

// Expected figures are worked out by hand, never with the code under test.

const it1 = (q: string, p: string, r = "24") => ({
  quantity: q,
  unitPrice: p,
  taxRate: r,
});

const linesOf = (lines: { taxAmount: string; lineTotal: string }[]) =>
  lines.map((l) => [l.taxAmount, l.lineTotal]);

const totalsOf = (t: {
  subtotal: string;
  taxAmount: string;
  total: string;
}) => [t.subtotal, t.taxAmount, t.total];

describe("quoteFigures", () => {
  it("A: 2 x 10.10 at 24% is 25.05", () => {
    const r = quoteFigures([it1("2", "10.10")], false, "EUR");
    expect(linesOf(r.lines)).toEqual([["4.85", "25.05"]]);
    expect(totalsOf(r.totals)).toEqual(["20.20", "4.85", "25.05"]);
  });

  it("B: three small lines share one rounded tax", () => {
    const items = [it1("1", "0.10"), it1("1", "0.10"), it1("1", "0.10")];
    const r = quoteFigures(items, false, "EUR");
    expect(linesOf(r.lines)).toEqual([
      ["0.03", "0.13"],
      ["0.02", "0.12"],
      ["0.02", "0.12"],
    ]);
    expect(totalsOf(r.totals)).toEqual(["0.30", "0.07", "0.37"]);
  });

  it("C: several rates and a 0% line", () => {
    const items = [
      it1("1", "100.00", "24"),
      it1("1", "50.00", "13"),
      it1("1", "20.00", "0"),
    ];
    const r = quoteFigures(items, false, "EUR");
    expect(linesOf(r.lines)).toEqual([
      ["24.00", "124.00"],
      ["6.50", "56.50"],
      ["0.00", "20.00"],
    ]);
    expect(totalsOf(r.totals)).toEqual(["170.00", "30.50", "200.50"]);
  });

  it("D: prices including tax, two rates", () => {
    const items = [it1("1", "124.00", "24"), it1("1", "113.00", "13")];
    const r = quoteFigures(items, true, "EUR");
    expect(linesOf(r.lines)).toEqual([
      ["24.00", "124.00"],
      ["13.00", "113.00"],
    ]);
    expect(totalsOf(r.totals)).toEqual(["200.00", "37.00", "237.00"]);
  });

  it("E: price including tax, one line", () => {
    const r = quoteFigures([it1("1", "24.00")], true, "EUR");
    expect(linesOf(r.lines)).toEqual([["4.65", "24.00"]]);
    expect(totalsOf(r.totals)).toEqual(["19.35", "4.65", "24.00"]);
  });

  it("F1: 0.005 rounds up", () => {
    const r = quoteFigures([it1("0.5", "0.01", "0")], false, "EUR");
    expect(linesOf(r.lines)).toEqual([["0.00", "0.01"]]);
    expect(totalsOf(r.totals)).toEqual(["0.01", "0.00", "0.01"]);
  });

  it("F2: tax of 1.025 rounds up", () => {
    const r = quoteFigures([it1("1", "10.25", "10")], false, "EUR");
    expect(linesOf(r.lines)).toEqual([["1.03", "11.28"]]);
    expect(totalsOf(r.totals)).toEqual(["10.25", "1.03", "11.28"]);
  });

  it("G: five 0.05 lines at 10%", () => {
    const items = Array.from({ length: 5 }, () => it1("1", "0.05", "10"));
    const r = quoteFigures(items, false, "EUR");
    expect(linesOf(r.lines)).toEqual([
      ["0.01", "0.06"],
      ["0.01", "0.06"],
      ["0.01", "0.06"],
      ["0.00", "0.05"],
      ["0.00", "0.05"],
    ]);
    expect(totalsOf(r.totals)).toEqual(["0.25", "0.03", "0.28"]);
  });

  it("H: a currency without minor units", () => {
    const r = quoteFigures([it1("1", "1000.50", "10")], false, "JPY");
    expect(linesOf(r.lines)).toEqual([["100.00", "1101.00"]]);
    expect(totalsOf(r.totals)).toEqual(["1001.00", "100.00", "1101.00"]);
  });

  it("I: the largest quantity", () => {
    const r = quoteFigures([it1("99999999.9999", "0.01", "0")], false, "EUR");
    expect(linesOf(r.lines)).toEqual([["0.00", "1000000.00"]]);
    expect(totalsOf(r.totals)).toEqual(["1000000.00", "0.00", "1000000.00"]);
  });

  it("J: an empty or unreadable number counts as 0 and does not throw", () => {
    const r = quoteFigures([it1("", "10"), it1("abc", "10")], false, "EUR");
    expect(linesOf(r.lines)).toEqual([
      ["0.00", "0.00"],
      ["0.00", "0.00"],
    ]);
    expect(totalsOf(r.totals)).toEqual(["0.00", "0.00", "0.00"]);
  });

  it("the same lines as an invoice document give the same totals", () => {
    const asDocument = (items: ReturnType<typeof it1>[]) =>
      computeDocument({
        currency: "EUR",
        pricesIncludeTax: false,
        lines: items.map((i, n) => ({
          position: n + 1,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          taxes: [{ taxType: "vat", categoryCode: "S", rate: i.taxRate }],
        })),
      }).totals.payableTotal;
    const a = [it1("2", "10.10")];
    const b = [it1("1", "0.10"), it1("1", "0.10"), it1("1", "0.10")];
    expect(asDocument(a)).toBe("25.05");
    expect(quoteFigures(a, false, "EUR").totals.total).toBe("25.05");
    expect(asDocument(b)).toBe("0.37");
    expect(quoteFigures(b, false, "EUR").totals.total).toBe("0.37");
  });

  it("figures worked out again from the same lines are the same", () => {
    const items = [it1("1", "0.10"), it1("1", "0.10"), it1("1", "0.10")];
    expect(quoteFigures(items, false, "EUR")).toEqual(
      quoteFigures(items, false, "EUR"),
    );
  });
});
