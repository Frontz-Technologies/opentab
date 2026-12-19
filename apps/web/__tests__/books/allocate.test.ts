import { describe, it, expect } from "vitest";
import { allocateLargestRemainder } from "@/lib/books/allocate";

describe("allocateLargestRemainder", () => {
  it("allocates exact thirds", () => {
    expect(
      allocateLargestRemainder("0.03", ["0.01", "0.01", "0.01"], "EUR"),
    ).toEqual(["0.01", "0.01", "0.01"]);
  });

  it("gives leftover cents to the largest remainders", () => {
    expect(
      allocateLargestRemainder("5.81", ["1.9367", "1.9367", "1.9366"], "EUR"),
    ).toEqual(["1.94", "1.94", "1.93"]);
  });

  it("puts everything on the first line when all shares are zero", () => {
    expect(allocateLargestRemainder("1.00", ["0", "0"], "EUR")).toEqual([
      "1.00",
      "0.00",
    ]);
  });

  it("uses the currency's minor units", () => {
    expect(
      allocateLargestRemainder("10", ["3.333", "3.333", "3.334"], "JPY"),
    ).toEqual(["3.00", "3.00", "4.00"]);
  });

  it("returns [] for no shares and a zero total", () => {
    expect(allocateLargestRemainder("0.00", [], "EUR")).toEqual([]);
  });

  it("throws for no shares and a non-zero total", () => {
    expect(() => allocateLargestRemainder("1.00", [], "EUR")).toThrow();
  });

  it("breaks ties by lower index", () => {
    expect(allocateLargestRemainder("0.01", ["0.005", "0.005"], "EUR")).toEqual(
      ["0.01", "0.00"],
    );
  });

  it("throws when the shares are far from the total", () => {
    expect(() => allocateLargestRemainder("0.01", ["1", "1"], "EUR")).toThrow();
  });
});
