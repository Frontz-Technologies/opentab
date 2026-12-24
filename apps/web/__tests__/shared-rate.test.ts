import { describe, it, expect } from "vitest";
import { sharedRate } from "@/lib/invoicing/shared-rate";

const rows = (...rates: string[]) => rates.map((taxRate) => ({ taxRate }));

describe("sharedRate", () => {
  it.each([
    ["no lines", [], null],
    ["one line", ["24.00"], "24"],
    ["the same rate written twice", ["24.00", "24"], "24"],
    ["two rates", ["24", "13"], null],
    ["a typed zero", ["0"], "0"],
    ["zero written twice", ["0.00", "0"], "0"],
    ["an empty rate", [""], null],
    ["an unreadable rate", ["abc"], null],
    ["a later empty rate", ["24", ""], null],
    ["a decimal rate", ["13.5", "13.50"], "13.5"],
  ])("%s", (_name, rates, want) => {
    expect(sharedRate(rows(...rates))).toBe(want);
  });
});
