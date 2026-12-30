import { describe, it, expect } from "vitest";
import { saleAmounts } from "@/lib/import/sales/amounts";
import { sumAmounts } from "@/lib/books";

const EUR = "EUR";

describe("saleAmounts", () => {
  it("accepts lines that add up to the file total without VAT (way 3a)", () => {
    const result = saleAmounts(
      [
        { quantity: "2", unitPrice: "50.00", taxRate: "24" },
        { quantity: "1", unitPrice: "10.00", taxRate: "13" },
      ],
      "135.30",
      EUR,
      false,
    );
    expect(result).toEqual({
      ok: true,
      lines: [
        { netAmount: "100.00", categoryCode: "S", taxAmount: "24.00" },
        { netAmount: "10.00", categoryCode: "S", taxAmount: "1.30" },
      ],
    });
  });

  it("rejects a total one cent off with no other way to fit", () => {
    expect(
      saleAmounts(
        [
          { quantity: "2", unitPrice: "50.00", taxRate: "24" },
          { quantity: "1", unitPrice: "10.00", taxRate: "13" },
        ],
        "135.31",
        EUR,
        false,
      ),
    ).toEqual({ ok: false, linesTotal: "135.30", fitsOtherWay: false });
  });

  it("falls back to per-rate grouping when per-line rounding misses", () => {
    const lines = [
      { quantity: "1", unitPrice: "10.10", taxRate: "24" },
      { quantity: "1", unitPrice: "10.10", taxRate: "24" },
    ];
    const result = saleAmounts(lines, "25.05", EUR, false);
    expect(result).toEqual({
      ok: true,
      lines: [
        { netAmount: "10.10", categoryCode: "S", taxAmount: "2.43" },
        { netAmount: "10.10", categoryCode: "S", taxAmount: "2.42" },
      ],
    });
  });

  it("accepts the per-line split when it already fits", () => {
    const lines = [
      { quantity: "1", unitPrice: "10.10", taxRate: "24" },
      { quantity: "1", unitPrice: "10.10", taxRate: "24" },
    ];
    const result = saleAmounts(lines, "25.04", EUR, false);
    expect(result).toEqual({
      ok: true,
      lines: [
        { netAmount: "10.10", categoryCode: "S", taxAmount: "2.42" },
        { netAmount: "10.10", categoryCode: "S", taxAmount: "2.42" },
      ],
    });
  });

  it("rejects totals neither way reaches", () => {
    const lines = [
      { quantity: "1", unitPrice: "10.10", taxRate: "24" },
      { quantity: "1", unitPrice: "10.10", taxRate: "24" },
    ];
    for (const total of ["25.03", "25.06"]) {
      expect(saleAmounts(lines, total, EUR, false)).toEqual({
        ok: false,
        linesTotal: "25.04",
        fitsOtherWay: false,
      });
    }
  });

  it("reports the other way as possible for a gross price filed as net", () => {
    const lines = [{ quantity: "1", unitPrice: "124.00", taxRate: "24" }];
    expect(saleAmounts(lines, "124.00", EUR, false)).toEqual({
      ok: false,
      linesTotal: "153.76",
      fitsOtherWay: true,
    });
    expect(saleAmounts(lines, "124.00", EUR, true)).toEqual({
      ok: true,
      lines: [{ netAmount: "100.00", categoryCode: "S", taxAmount: "24.00" }],
    });
  });

  it("reports the other way for a single 1 x 100.00 line at 24%", () => {
    const lines = [{ quantity: "1", unitPrice: "100.00", taxRate: "24" }];
    expect(saleAmounts(lines, "124.00", EUR, true)).toEqual({
      ok: false,
      linesTotal: "100.00",
      fitsOtherWay: true,
    });
    expect(saleAmounts(lines, "100.00", EUR, false)).toEqual({
      ok: false,
      linesTotal: "124.00",
      fitsOtherWay: true,
    });
    expect(saleAmounts(lines, "130.00", EUR, true)).toEqual({
      ok: false,
      linesTotal: "100.00",
      fitsOtherWay: false,
    });
    expect(saleAmounts(lines, "130.00", EUR, false)).toEqual({
      ok: false,
      linesTotal: "124.00",
      fitsOtherWay: false,
    });
  });

  it("splits tax-inclusive nets by largest remainder", () => {
    const lines = [
      { quantity: "1", unitPrice: "10.00", taxRate: "24" },
      { quantity: "1", unitPrice: "10.00", taxRate: "24" },
    ];
    const result = saleAmounts(lines, "20.00", EUR, true);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(sumAmounts(result.lines.map((l) => l.netAmount))).toBe("16.13");
    expect(sumAmounts(result.lines.map((l) => l.taxAmount))).toBe("3.87");
  });

  it("marks a zero rate as category Z", () => {
    expect(
      saleAmounts(
        [{ quantity: "1", unitPrice: "80.00", taxRate: "0" }],
        "80.00",
        EUR,
        false,
      ),
    ).toEqual({
      ok: true,
      lines: [{ netAmount: "80.00", categoryCode: "Z", taxAmount: "0.00" }],
    });
  });

  it("handles a currency with no minor digits", () => {
    expect(
      saleAmounts(
        [{ quantity: "1", unitPrice: "333", taxRate: "10" }],
        "366",
        "JPY",
        false,
      ),
    ).toEqual({
      ok: true,
      lines: [{ netAmount: "333.00", categoryCode: "S", taxAmount: "33.00" }],
    });
  });

  it("rounds each tiny line on its own", () => {
    const lines = [
      { quantity: "0.3333", unitPrice: "1.00", taxRate: "24" },
      { quantity: "0.3333", unitPrice: "1.00", taxRate: "24" },
      { quantity: "0.3333", unitPrice: "1.00", taxRate: "24" },
    ];
    expect(saleAmounts(lines, "1.23", EUR, false)).toEqual({
      ok: true,
      lines: [
        { netAmount: "0.33", categoryCode: "S", taxAmount: "0.08" },
        { netAmount: "0.33", categoryCode: "S", taxAmount: "0.08" },
        { netAmount: "0.33", categoryCode: "S", taxAmount: "0.08" },
      ],
    });
  });
});
