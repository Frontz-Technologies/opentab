import { describe, it, expect } from "vitest";
import { sameMoney } from "@/lib/documents/draft-expense";

describe("sameMoney", () => {
  it("compares to the cent", () => {
    expect(sameMoney("100", "100.00")).toBe(true);
    expect(sameMoney("24.1", "24.10")).toBe(true);
    expect(sameMoney("24.10", "24.11")).toBe(false);
  });

  it("equals null only to null", () => {
    expect(sameMoney(null, null)).toBe(true);
    expect(sameMoney(null, "0.00")).toBe(false);
    expect(sameMoney("0.00", null)).toBe(false);
  });
});
