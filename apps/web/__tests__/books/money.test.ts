import { describe, it, expect } from "vitest";
import { roundAmount, sumAmounts, minorUnits } from "@/lib/books/money";

describe("roundAmount", () => {
  it("rounds half up to 2 fraction digits", () => {
    expect(roundAmount("2.345", "EUR")).toBe("2.35");
    expect(roundAmount("2.344", "EUR")).toBe("2.34");
    expect(roundAmount("0.005", "EUR")).toBe("0.01");
  });

  it("uses the currency's minor units, capped at 2, and keeps 2 digits", () => {
    expect(roundAmount("124.5", "JPY")).toBe("125.00");
    expect(roundAmount("1.2345", "KWD")).toBe("1.23");
  });
});

describe("sumAmounts", () => {
  it("sums exactly with 2 decimals", () => {
    expect(sumAmounts(["0.10", "0.20"])).toBe("0.30");
  });

  it("returns zero for an empty list", () => {
    expect(sumAmounts([])).toBe("0.00");
  });
});

describe("minorUnits", () => {
  it("returns the minor units capped at 2", () => {
    expect(minorUnits("JPY")).toBe(0);
    expect(minorUnits("EUR")).toBe(2);
    expect(minorUnits("KWD")).toBe(2);
  });

  it("throws for an unknown currency", () => {
    expect(() => minorUnits("XYZ")).toThrow(RangeError);
    // "" is a preview that has no currency yet.
    expect(minorUnits("")).toBe(2);
  });
});
