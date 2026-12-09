import { describe, expect, it } from "vitest";
import { parseXsdAmount } from "@/lib/country/providers/gr/integrations/mydata/inbound/xsd-numbers";

describe("parseXsdAmount", () => {
  it.each([
    ["12.50", "12.50"],
    ["100", "100"],
    ["0", "0"],
    ["007", "007"],
    ["12.500", "12.50"],
    ["0.000", "0.00"],
    ["+5", "5"],
    ["007.50", "007.50"],
    ["007.500", "7.50"],
    [".5", "0.5"],
    ["5.", "5"],
    ["-0.00", "0.00"],
    ["-0", "0"],
    [" 7.5 ", "7.5"],
    ["\n12.50\n", "12.50"],
    ["123456789012345", "123456789012345"],
    ["12345678901234.5", "12345678901234.5"],
    ["0.10", "0.10"],
  ])("accepts %j as %j", (input, value) => {
    expect(parseXsdAmount(input)).toEqual({ ok: true, value });
  });

  it.each([
    [undefined, "missing"],
    [null, "missing"],
    ["", "empty"],
    ["  ", "empty"],
    ["1.234", "decimals"],
    ["0.001", "decimals"],
    ["-1.00", "negative"],
    ["-0.5", "negative"],
    ["1234567890123456", "too_long"],
    ["1234567890123456.0", "too_long"],
    ["12345678901234.55", "too_long"],
    ["12,5", "not_number"],
    ["abc", "not_number"],
    [".", "not_number"],
    ["+", "not_number"],
    ["1e3", "not_number"],
    [5, "not_number"],
  ])("rejects %j with %s", (input, reason) => {
    expect(parseXsdAmount(input)).toEqual({ ok: false, reason });
  });
});

describe("parseXsdAmount on long input", () => {
  it("answers a very long refused input quickly", () => {
    const started = Date.now();
    expect(parseXsdAmount(`1.${"0".repeat(200_000)}1`)).toEqual({
      ok: false,
      reason: "decimals",
    });
    expect(parseXsdAmount(`1${" ".repeat(200_000)}x`)).toEqual({
      ok: false,
      reason: "not_number",
    });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
