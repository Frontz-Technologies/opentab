import { readImportAmount } from "@/lib/import/core/amount";
import { describe, it, expect } from "vitest";

describe("eu", () => {
  it.each([
    ["1.234,56", "1234.56"],
    ["1234,56", "1234.56"],
    ["1.234", "1234"],
    ["1,234", null],
    ["100,00", "100.00"],
    ["0,10", "0.10"],
  ])("reads %s as %s", (text, expected) => {
    expect(readImportAmount(text, 2, "eu")).toBe(expected);
  });
});

describe("us", () => {
  it.each([
    ["1,234.56", "1234.56"],
    ["1,234", "1234"],
    ["1.234", null],
    ["100.00", "100.00"],
    ["0.10", "0.10"],
    ["1234.5", "1234.5"],
  ])("reads %s as %s", (text, expected) => {
    expect(readImportAmount(text, 2, "us")).toBe(expected);
  });
});

describe("fr", () => {
  it("reads a space as thousands", () => {
    expect(readImportAmount("1 234,56", 2, "fr")).toBe("1234.56");
  });
});

describe("currency signs, codes and spaces", () => {
  it.each([
    ["€ 12,50", "eu", "12.50"],
    ["12.50 EUR", "us", "12.50"],
    ["$1,200.00", "us", "1200.00"],
  ] as const)("reads %s (%s) as %s", (text, format, expected) => {
    expect(readImportAmount(text, 2, format)).toBe(expected);
  });
});

describe("not an amount", () => {
  it.each([
    "1.2.3",
    "12a",
    "12ab",
    "12 34",
    "1e5",
    "(12.50)",
    "-5",
    "",
    "abc",
    "1,234,56",
  ])("refuses %s", (text) => {
    expect(readImportAmount(text, 2, "us")).toBeNull();
  });
});

describe("four decimals", () => {
  it.each([
    ["1.5", "1.5"],
    ["2.12345", null],
  ])("reads %s as %s", (text, expected) => {
    expect(readImportAmount(text, 4, "us")).toBe(expected);
  });
});

describe("quantity uses the money separator rule", () => {
  it.each([
    ["1,500", 4, "us", "1500"],
    ["1.500", 4, "eu", "1500"],
    ["1.000", 4, "eu", "1000"],
  ] as const)(
    "reads %s (%s decimals, %s) as %s",
    (text, decimals, format, expected) => {
      expect(readImportAmount(text, decimals, format)).toBe(expected);
    },
  );
});
