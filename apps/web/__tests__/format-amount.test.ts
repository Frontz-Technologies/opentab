import { describe, it, expect } from "vitest";
import {
  formatAmount,
  formatSourceChange,
} from "@/app/(app)/documents/format-amount";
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

  it("writes the number in the user's format, without a symbol, when no currency is stated", () => {
    expect(formatAmount("1234.50", null, "eu")).toBe("1.234,50");
    expect(formatAmount("1234.50", null, "us")).toBe("1,234.50");
    expect(formatAmount("10", null)).toBe("10,00");
  });

  it("does not throw on an unknown currency code", () => {
    expect(formatAmount("10.00", "ZZZZ")).toBe("10.00 ZZZZ");
  });

  it("returns a non-numeric amount unchanged", () => {
    expect(formatAmount("abc", "EUR")).toBe("abc");
  });
});

describe("formatSourceChange", () => {
  it("formats all four amounts, keeping a credit's minus sign", () => {
    expect(
      formatSourceChange(
        {
          expenseTotal: "-124.00",
          expenseVat: "-24.00",
          recordTotal: "-100.00",
          recordVat: "0.00",
        },
        "EUR",
        "us",
      ),
    ).toEqual({
      expenseTotal: formatAmount("-124.00", "EUR", "us"),
      expenseVat: formatAmount("-24.00", "EUR", "us"),
      recordTotal: formatAmount("-100.00", "EUR", "us"),
      recordVat: "€0.00",
    });
    expect(formatAmount("-124.00", "EUR", "us")).toContain("124.00");
  });
});
