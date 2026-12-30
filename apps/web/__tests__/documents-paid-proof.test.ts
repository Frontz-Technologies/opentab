import { describe, expect, it } from "vitest";
import { classifyExtraction } from "@/lib/documents/classify-extraction";
import { paidProofOf, proofQuoteOf } from "@/lib/documents/paid-proof";
import { normalizeExtractedData } from "@/lib/expenses/ai-extraction";

const NOW = new Date("2026-12-20T12:00:00Z");
const answer = (over: Record<string, unknown> = {}) => ({
  vendorName: "Sample Cafe",
  date: "2026-12-14",
  totalAmount: "124.00",
  currency: "EUR",
  documentType: "receipt",
  paymentProof: "CASH 130.00 CHANGE 6.00",
  paymentDemand: "",
  lineItems: [],
  ...over,
});
const proofOf = (over: Record<string, unknown> = {}) => {
  const data = normalizeExtractedData(answer(over));
  return paidProofOf(data, classifyExtraction(data, NOW));
};

describe("paidProofOf", () => {
  it.each([
    ["B54 cash and change", "CASH 130.00 CHANGE 6.00"],
    ["B54 decimal commas", "ΜΕΤΡΗΤΑ 130,00 ΡΕΣΤΑ 6,00"],
    ["a word alone", "PAID"],
    ["a date is no amount", "Paid on 14/12/2026"],
    ["currency without decimals", "Paid 124 EUR"],
    ["thousands", "CARD 1.240,00"],
  ])("pays: %s", (_, paymentProof) => {
    expect(proofOf({ paymentProof })).toBe(paymentProof);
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
    ["card 4111-1111-1111-1111 ok", "card 1111 ok"],
    ["card 4111111111111111 124.00", "card 1111 124.00"],
    ["PAID IBAN XX16 0110 1250 0000 0001 2300 695", "PAID IBAN XX0695"],
    ["card 4111 - 1111 - 1111 - 1111 ok", "card 1111 ok"],
    ["card 4111.1111.1111.1111 ok", "card 1111 ok"],
    ["card 4111/1111/1111/1111 ok", "card 1111 ok"],
    ["PAID 14-12-2026 12:30:22", "PAID 14-12-2026 12:30:22"],
    ["cash\n130.00\tchange 6.00", "cash 130.00 change 6.00"],
  ])("stores %j as %j", (paymentProof, stored) => {
    expect(proofOf({ paymentProof })).toBe(stored);
  });

  it("B58: a half-read file keeps its quote to show, and pays nothing", () => {
    const data = normalizeExtractedData(answer({ totalAmount: null }));
    expect(paidProofOf(data, classifyExtraction(data, NOW))).toBeNull();
    expect(proofQuoteOf(data, null)).toBe("CASH 130.00 CHANGE 6.00");
  });
});

/** What counts as proof, quote by quote: the total, and whether the words pay it. */
const QUOTES: [string, string, "paid" | "unpaid"][] = [
  // The words of payment.
  ["PAID", "124.00", "paid"],
  ["ΕΞΟΦΛΗΘΗΚΕ", "124.00", "paid"],
  ["PAGADO", "124.00", "paid"],
  ["BEZAHLT", "124.00", "paid"],
  ["UNPAID", "124.00", "unpaid"],
  ["ΑΝΕΞΟΦΛΗΤΟ", "124.00", "unpaid"],
  ["PENDIENTE DE PAGO", "124.00", "unpaid"],
  ["unbezahlt", "124.00", "unpaid"],
  ["Payment due 14/01/2027", "124.00", "unpaid"],
  ["Pay by 14 January", "124.00", "unpaid"],
  ["DECLINED 124.00", "124.00", "unpaid"],
  ["REFUND 124.00", "124.00", "unpaid"],
  ["Total 124.00", "124.00", "unpaid"],
  ["We accept Visa", "124.00", "unpaid"],
  ["Cash only", "124.00", "unpaid"],
  ["No pagado", "124.00", "unpaid"],
  ["Nicht bezahlt", "124.00", "unpaid"],
  // Every amount is explained.
  ["Paid 50.00 of 124.00", "124.00", "unpaid"],
  ["Total 124.00 Deposit 50.00 PAID", "124.00", "unpaid"],
  ["PAID 124.00 50.00", "124.00", "unpaid"],
  ["CASH 130.00 CHANGE 6.00", "124.00", "paid"],
  ["CASH 130.00 TOTAL 124.00 CHANGE 6.00", "124.00", "paid"],
  ["GIFT VOUCHER 24.00 CASH 100.00 TOTAL 124.00", "124.00", "paid"],
  ["GIFT VOUCHER 24.00 CASH 100.00", "124.00", "unpaid"],
  ["VISA ****1234 EUR 50.00", "124.00", "unpaid"],
  ["PAID 14/12/2026 EUR 50.00", "124.00", "unpaid"],
  ["APPROVED 004512 EUR 50.00", "124.00", "unpaid"],
  // A bare number is explained only as a reference.
  ["Paid 50", "124.00", "unpaid"],
  ["Paid 50 zl", "124.00", "unpaid"],
  ["Paid by card 50", "124.00", "unpaid"],
  ["VISA **** 0000 APPROVED code 000000", "124.00", "paid"],
  ["Paid with Visa ending 0000 on 14 December 2026", "124.00", "paid"],
  ["VISA 1111 APPROVED 124.00", "124.00", "paid"],
  ["Paid 124 EUR", "124.00", "paid"],
  ["Paid 1 234,56 EUR", "1234.56", "paid"],
  ["Paid 1.234,56 EUR", "1234.56", "paid"],
  ["Paid -124.00", "124.00", "unpaid"],
];

describe("the words and amounts of a quote", () => {
  it.each(QUOTES)("%j against %s is %s", (paymentProof, totalAmount, want) => {
    const quote = proofOf({ paymentProof, totalAmount });
    expect(quote === null ? "unpaid" : "paid").toBe(want);
  });
});
