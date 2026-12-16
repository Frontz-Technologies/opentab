import { describe, it, expect } from "vitest";
import { signedAmount } from "@/lib/documents/signed-amount";

describe("signedAmount", () => {
  it("negates positive credit note amounts", () => {
    expect(signedAmount("credit_note", "37.50")).toBe("-37.50");
    expect(signedAmount("credit_note", "7.25")).toBe("-7.25");
    expect(signedAmount("credit_note", "22.8")).toBe("-22.8");
  });

  it("keeps an already negative credit note amount, never doubled", () => {
    expect(signedAmount("credit_note", "-37.50")).toBe("-37.50");
  });

  it("does not produce a minus zero", () => {
    expect(signedAmount("credit_note", "0.00")).toBe("0.00");
    expect(signedAmount("credit_note", "-0.00")).toBe("0.00");
  });

  it("passes null through", () => {
    expect(signedAmount("credit_note", null)).toBeNull();
    expect(signedAmount("invoice", null)).toBeNull();
  });

  it("leaves other kinds unchanged", () => {
    expect(signedAmount("invoice", "37.50")).toBe("37.50");
    expect(signedAmount("receipt", "-37.50")).toBe("-37.50");
    expect(signedAmount(null, "37.50")).toBe("37.50");
  });

  it("leaves a non-numeric string unchanged", () => {
    expect(signedAmount("credit_note", "abc")).toBe("abc");
  });
});
