import { describe, it, expect } from "vitest";
import { signedAmount } from "@/lib/documents/signed-amount";

describe("signedAmount", () => {
  it("negates positive credit note amounts", () => {
    expect(signedAmount("credit_note", "14.31")).toBe("-14.31");
    expect(signedAmount("credit_note", "5.1")).toBe("-5.1");
    expect(signedAmount("credit_note", "11.4")).toBe("-11.4");
  });

  it("keeps an already negative credit note amount, never doubled", () => {
    expect(signedAmount("credit_note", "-14.31")).toBe("-14.31");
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
    expect(signedAmount("invoice", "14.31")).toBe("14.31");
    expect(signedAmount("receipt", "-14.31")).toBe("-14.31");
    expect(signedAmount(null, "14.31")).toBe("14.31");
  });

  it("leaves a non-numeric string unchanged", () => {
    expect(signedAmount("credit_note", "abc")).toBe("abc");
  });
});
