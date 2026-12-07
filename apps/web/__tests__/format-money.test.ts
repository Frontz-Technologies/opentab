import { describe, it, expect } from "vitest";
import { formatMoney } from "@/lib/currency/format-money";

const intl = (locale: string, currency: string, value: number) =>
  new Intl.NumberFormat(locale, { style: "currency", currency }).format(value);

describe("formatMoney", () => {
  it("formats in the given locale", () => {
    expect(formatMoney("1234.50", "EUR", "en")).toBe(intl("en", "EUR", 1234.5));
    expect(formatMoney("1234.50", "EUR", "el")).toBe(intl("el", "EUR", 1234.5));
  });

  it("accepts a lowercase currency code", () => {
    expect(formatMoney("10.00", "eur", "en")).toBe(intl("en", "EUR", 10));
  });

  it("returns the plain amount with no currency", () => {
    expect(formatMoney("10.00", null, "en")).toBe("10.00");
  });

  it("does not throw on an unknown currency code", () => {
    expect(formatMoney("10.00", "ZZZZ", "en")).toBe("10.00 ZZZZ");
  });

  it("returns a non-numeric amount unchanged", () => {
    expect(formatMoney("abc", "EUR", "en")).toBe("abc");
  });
});
