import { describe, it, expect } from "vitest";
import { formatDecimal, formatMoney, formatPercent } from "../lib/currency";

describe("formatMoney", () => {
  it("formats in full by default with the eu separators", () => {
    expect(formatMoney(1234.5, "EUR")).toBe("€1.234,50");
  });

  it.each([
    ["us", "€1,234.50"],
    ["eu", "€1.234,50"],
    ["fr", "€1 234,50"],
  ] as const)("uses the %s separators", (numberFormat, expected) => {
    expect(formatMoney(1234.5, "EUR", { numberFormat })).toBe(expected);
  });

  it("keeps full digits below 10,000 and abbreviates above in auto mode", () => {
    const o = { compact: "auto", numberFormat: "us" } as const;
    expect(formatMoney(9215.5, "EUR", o)).toBe("€9,215.50");
    expect(formatMoney(12_345_678.9, "EUR", o)).toBe("€12.3M");
  });

  it("abbreviates always when compact is true, never when false", () => {
    const us = { numberFormat: "us" } as const;
    expect(formatMoney(1500, "EUR", { ...us, compact: true })).toBe("€1.5K");
    expect(formatMoney(12_345_678.9, "EUR", us)).toBe("€12,345,678.90");
  });

  it("keeps the sign for negative amounts, full and abbreviated", () => {
    const o = { numberFormat: "us" } as const;
    expect(formatMoney(-2321.4, "EUR", o)).toBe("-€2,321.40");
    expect(formatMoney(-20_000_000, "EUR", { ...o, compact: "auto" })).toBe(
      "-€20M",
    );
  });

  it("formats zero", () => {
    expect(formatMoney(0, "EUR", { numberFormat: "us" })).toBe("€0.00");
  });

  it("always shows two decimals, as stored and printed on documents", () => {
    const o = { numberFormat: "us" } as const;
    expect(formatMoney(1128.87, "JPY", o)).toBe("¥1,128.87");
    expect(formatMoney(1.5, "KWD", o)).toBe("KWD\u00a01.50");
  });

  it("uses the given currency, not EUR", () => {
    expect(formatMoney(10, "USD", { numberFormat: "us" })).toBe("$10.00");
  });
});

describe("formatPercent", () => {
  it.each([
    ["us", "91.5"],
    ["eu", "91,5"],
    ["fr", "91,5"],
  ] as const)("uses the %s decimal separator", (numberFormat, expected) => {
    expect(formatPercent(91.54, numberFormat)).toBe(expected);
  });

  it("keeps the sign and one decimal", () => {
    expect(formatPercent(-12, "eu")).toBe("-12,0");
  });
});

describe("formatDecimal", () => {
  it.each([
    ["1.5000", "us", "1.5"],
    ["1.5000", "eu", "1,5"],
    ["2.0000", "eu", "2"],
    ["24.00", "fr", "24"],
    ["1234.5", "eu", "1.234,5"],
    ["0.1250", "us", "0.125"],
  ] as const)("%s in %s is %s", (value, numberFormat, expected) => {
    expect(formatDecimal(Number(value), numberFormat)).toBe(expected);
  });
});
