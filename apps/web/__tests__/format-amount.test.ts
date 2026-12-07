import { describe, it, expect } from "vitest";
import { formatAmount } from "@/app/(app)/documents/format-amount";
import { formatMoney } from "@/lib/currency";

describe("formatAmount", () => {
  it("uses the shared money formatter", () => {
    expect(formatAmount("1234.50", "EUR")).toBe(formatMoney(1234.5, "EUR"));
  });

  it("follows the user's number format", () => {
    expect(formatAmount("1234.50", "EUR", "us")).toBe("€1,234.50");
    expect(formatAmount("1234.50", "EUR", "eu")).toBe("€1.234,50");
  });

  it("accepts a lowercase currency code", () => {
    expect(formatAmount("10.00", "eur")).toBe(formatMoney(10, "EUR"));
  });

  it("returns the plain amount with no currency", () => {
    expect(formatAmount("10.00", null)).toBe("10.00");
  });

  it("does not throw on an unknown currency code", () => {
    expect(formatAmount("10.00", "ZZZZ")).toBe("10.00 ZZZZ");
  });

  it("returns a non-numeric amount unchanged", () => {
    expect(formatAmount("abc", "EUR")).toBe("abc");
  });
});
