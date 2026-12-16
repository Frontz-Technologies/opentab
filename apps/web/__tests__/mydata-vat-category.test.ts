import { describe, it, expect } from "vitest";
import { vatRateForCategory } from "../lib/country/providers/gr/integrations/mydata/inbound/vat-category";
import {
  checkLineTotals,
  groupDetailsByVat,
} from "../lib/country/providers/gr/integrations/mydata/inbound/vat-groups";
import {
  fromCents,
  toCents,
} from "../lib/country/providers/gr/integrations/mydata/inbound/money-cents";
import { MYDATA_VAT_CATEGORIES } from "../lib/country/providers/gr/integrations/mydata/classification-codes";

describe("vatRateForCategory", () => {
  it("matches the spec table, including 9 (3%) and 10 (4%)", () => {
    expect(vatRateForCategory(1)).toBe("24.00");
    expect(vatRateForCategory("2")).toBe("13.00");
    expect(vatRateForCategory(7)).toBe("0.00");
    expect(vatRateForCategory(9)).toBe("3.00");
    expect(vatRateForCategory(10)).toBe("4.00");
  });

  it("gives null for category 8 and unknown or odd codes", () => {
    for (const c of [8, 11, 0, -1, "x", "1.5", NaN]) {
      expect(vatRateForCategory(c)).toBeNull();
    }
  });

  it("agrees with the outbound rate-to-category map", () => {
    for (const [rate, { category }] of Object.entries(MYDATA_VAT_CATEGORIES)) {
      expect(Number(vatRateForCategory(category))).toBe(Number(rate));
    }
  });
});

describe("money cents", () => {
  it("round-trips and never goes through floats", () => {
    expect(toCents("12.5")).toBe(BigInt(1250));
    expect(toCents("0.07")).toBe(BigInt(7));
    expect(toCents("9999999999999.99")).toBe(BigInt("999999999999999"));
    expect(fromCents(BigInt(1250))).toBe("12.50");
    expect(fromCents(BigInt(5))).toBe("0.05");
    expect(fromCents(BigInt(-105))).toBe("-1.05");
    expect(() => toCents("1,5")).toThrow();
  });
});

describe("groupDetailsByVat", () => {
  const lines = [
    { netValue: "100.10", vatAmount: "24.02", vatCategory: "1" },
    { netValue: "0.10", vatAmount: "0.02", vatCategory: "1" },
    { netValue: "50.00", vatAmount: "6.50", vatCategory: "2" },
    { netValue: "20.00", vatAmount: "0.00", vatCategory: "7" },
    { netValue: "3.00", vatAmount: "0.00", vatCategory: "42" },
  ];

  it("sums per category in cents and keeps the AADE VAT", () => {
    const groups = groupDetailsByVat(lines);
    expect(groups.map((g) => g.categoryCode)).toEqual([1, 2, 7, 42]);
    expect(groups[0]).toMatchObject({
      taxRate: "24.00",
      net: "100.20",
      vat: "24.04",
      rateKnown: true,
    });
    expect(groups[2]).toMatchObject({ taxRate: "0.00", rateKnown: true });
    expect(groups[3]).toMatchObject({ taxRate: "0.00", rateKnown: false });
  });

  it("does not drift on many small amounts", () => {
    const many = Array.from({ length: 1000 }, () => ({
      netValue: "0.10",
      vatAmount: "0.02",
      vatCategory: "1",
    }));
    expect(groupDetailsByVat(many)[0]).toMatchObject({
      net: "100.00",
      vat: "20.00",
    });
  });

  it("checks the line sums against the summary within one cent", () => {
    const summary = { totalNetValue: "173.20", totalVatAmount: "30.54" };
    expect(checkLineTotals(lines, summary).ok).toBe(true);
    expect(
      checkLineTotals(lines, { ...summary, totalNetValue: "173.22" }).ok,
    ).toBe(false);
    expect(
      checkLineTotals(lines, { ...summary, totalVatAmount: "31.00" }).ok,
    ).toBe(false);
  });
});
