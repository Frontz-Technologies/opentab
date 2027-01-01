import { describe, expect, it } from "vitest";
import { classifyExtraction } from "@/lib/inbox/classify-extraction";
import { paidProofOf, proofQuoteOf } from "@/lib/inbox/paid-proof";
import { normalizeExtractedData } from "@/lib/expenses/ai-extraction";

const TODAY = "2026-12-20";
const NOW = new Date(`${TODAY}T12:00:00Z`);
const answer = (over: Record<string, unknown> = {}) => ({
  vendorName: "Sample Cafe",
  date: "2026-12-14",
  totalAmount: "124.00",
  currency: "EUR",
  documentType: "receipt",
  paymentStatus: "paid_in_full",
  paymentProof: "CASH 130.00 CHANGE 6.00",
  paymentDemand: "",
  lineItems: [],
  ...over,
});
const proofOf = (over: Record<string, unknown> = {}) => {
  const data = normalizeExtractedData(answer(over));
  return paidProofOf(data, classifyExtraction(data, NOW), TODAY);
};

describe("paidProofOf", () => {
  it.each([
    ["B54 cash and change", "CASH 130.00 CHANGE 6.00"],
    ["B54 decimal commas", "ΜΕΤΡΗΤΑ 130,00 ΡΕΣΤΑ 6,00"],
    ["a word alone", "PAID"],
    ["a date is no amount", "Paid on 14/12/2026"],
    ["currency without decimals", "Paid 124 EUR"],
    ["thousands", "CARD 1.240,00", "1240.00"],
  ])("pays: %s", (_, paymentProof, totalAmount = "124.00") => {
    expect(proofOf({ paymentProof, totalAmount })).toBe(paymentProof);
  });

  it.each([
    ["B55 no proof", { paymentProof: "" }],
    ["B55 proof left out", { paymentProof: undefined }],
    ["B56 a due date", { paymentProof: "PAID", paymentDemand: "Due 13/01" }],
    [
      "B57 a deposit and a balance",
      {
        paymentProof: "Deposit 50.00 paid by card",
        paymentDemand: "balance 74.00",
      },
    ],
    ["B58 no total", { totalAmount: null }],
    ["B59 a credit note", { documentType: "credit_note" }],
    ["not an invoice", { documentType: "other" }],
    ["B84 less than the total", { paymentProof: "Paid by card 50.00" }],
    ["less, with a currency sign", { paymentProof: "Paid €50" }],
    ["an amount that cannot be read", { paymentProof: "PAID 1.2.4,00" }],
    ["B85 the demand left out", { paymentDemand: undefined }],
    ["a demand that is null", { paymentDemand: null }],
    ["too short", { paymentProof: "x" }],
    ["too long", { paymentProof: "paid ".repeat(50) }],
  ])("does not pay: %s", (_, over) => {
    expect(proofOf(over)).toBeNull();
  });

  it("B86: cuts a card number to its last four and drops control characters", () => {
    expect(
      proofOf({
        paymentProof: "VISA 4111 1111 1111 1111\u202e APPROVED\u200b 124.00",
      }),
    ).toBe("VISA 1111 APPROVED 124.00");
  });

  it.each([
    ["card 4111-1111-1111-1111 124.00", "card 1111 124.00"],
    ["card 4111111111111111 124.00", "card 1111 124.00"],
    [
      "PAID 124.00 ref 1600 1101 2500 0000 0012 3006 95",
      "PAID 124.00 ref 0695",
    ],
    ["card 4111 - 1111 - 1111 - 1111 124.00", "card 1111 124.00"],
    ["card 4111.1111.1111.1111 124.00", "card 1111 124.00"],
    ["card 4111/1111/1111/1111 124.00", "card 1111 124.00"],
    ["PAID 14-12-2026 12:30:22", "PAID 14-12-2026 12:30:22"],
    ["cash\n130.00\tchange 6.00", "cash 130.00 change 6.00"],
  ])("stores %j as %j", (paymentProof, stored) => {
    expect(proofOf({ paymentProof })).toBe(stored);
  });

  it("B58: a half-read file keeps its quote to show, and pays nothing", () => {
    const data = normalizeExtractedData(answer({ totalAmount: null }));
    expect(paidProofOf(data, classifyExtraction(data, NOW), TODAY)).toBeNull();
    expect(proofQuoteOf(data, null, TODAY)).toBe("CASH 130.00 CHANGE 6.00");
  });
});
