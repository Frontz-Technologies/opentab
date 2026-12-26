import { describe, expect, it } from "vitest";
import { checkAmount } from "@/app/(app)/invoices/sale-payment-check";

describe("checkAmount", () => {
  it.each([
    ["", "74.00", "invalid"],
    ["0", "74.00", "zero"],
    ["0.00", "74.00", "zero"],
    ["12,50", "74.00", "invalid"],
    ["1.234", "74.00", "invalid"],
    ["abc", "74.00", "invalid"],
    ["-5", "74.00", "invalid"],
    ["74.01", "74.00", "exceedsOpen"],
    ["75", "74.00", "exceedsOpen"],
    ["74", "74.00", null],
    ["74.00", "74.00", null],
    ["0.5", "74.00", null],
    ["0.01", "74.00", null],
  ])("%j against %s is %s", (text, open, problem) => {
    expect(checkAmount(text, open)).toBe(problem);
  });
});
