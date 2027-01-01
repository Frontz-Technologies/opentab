import { describe, it, expect } from "vitest";
import { classifyExtraction } from "@/lib/inbox/classify-extraction";
import type { ExtractedExpenseData } from "@/lib/expenses";

const data = (o: Partial<ExtractedExpenseData> = {}): ExtractedExpenseData => ({
  vendorName: "Acme SA",
  vendorVat: "EL123456789",
  date: "2026-03-10",
  totalAmount: "124.50",
  netAmount: null,
  vatAmount: null,
  currency: "eur",
  description: null,
  categoryCode: null,
  documentNumber: "A-12",
  documentType: "invoice",
  lineItems: [],
  ...o,
});

const NOW = new Date("2026-06-01T12:00:00Z");
const kindOf = (o: Partial<ExtractedExpenseData>) =>
  classifyExtraction(data(o), NOW).kind;

describe("classifyExtraction", () => {
  it("accepts a full reading and normalises it", () => {
    expect(classifyExtraction(data(), NOW)).toEqual({
      kind: "complete",
      record: {
        kind: "invoice",
        amount: "124.5",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "A-12",
        counterpartyName: "Acme SA",
        counterpartyTaxId: "EL123456789",
      },
    });
  });

  it.each([
    ["receipt", "receipt"],
    ["credit_note", "credit_note"],
    [null, "invoice"],
  ] as const)("maps document type %s to kind %s", (type, kind) => {
    const r = classifyExtraction(data({ documentType: type }), NOW);
    expect(r).toMatchObject({ kind: "complete", record: { kind } });
  });

  it("calls a type of `other`, or an empty reading, not an invoice", () => {
    expect(kindOf({ documentType: "other" })).toBe("not_invoice");
    expect(
      kindOf({
        vendorName: null,
        vendorVat: null,
        totalAmount: null,
        documentType: null,
      }),
    ).toBe("not_invoice");
  });

  it.each([
    ["no total", { totalAmount: null }],
    ["a zero total", { totalAmount: "0" }],
    ["a total of 14 digits", { totalAmount: "12345678901234" }],
    ["a total that is not a number", { totalAmount: "abc" }],
    ["no date", { date: null }],
    ["a date that does not exist", { date: "2026-02-30" }],
    ["a date 11 years back", { date: "2015-05-01" }],
    ["a date 31 days ahead", { date: "2026-07-02" }],
    ["no vendor name and no VAT id", { vendorName: null, vendorVat: null }],
    ["a control character in the name", { vendorName: "Acme\u0000SA" }],
    ["a newline in the number", { documentNumber: "A\n12" }],
    ["a total of 1,234 (could be 1 234 or 1.234)", { totalAmount: "1,234" }],
    ["a total of 1.234 (could be 1 234 or 1.234)", { totalAmount: "1.234" }],
    ["a hex total", { totalAmount: "0x10" }],
    ["an exponent total", { totalAmount: "1e3" }],
    ["a total the books cannot hold", { totalAmount: "10000000000" }],
    ["a name over 255 characters", { vendorName: "a".repeat(256) }],
  ] as const)("keeps %s as incomplete", (_label, override) => {
    expect(kindOf(override)).toBe("incomplete");
  });

  it.each(["1.234", "1,234"])(
    "never turns a total of %s into 1.23 or any record",
    (totalAmount) => {
      const result = classifyExtraction(data({ totalAmount }), NOW);
      expect(result.kind).toBe("incomplete");
      expect(result).not.toHaveProperty("record");
    },
  );

  it("accepts the edges of the date window and a comma total", () => {
    expect(kindOf({ date: "2017-06-02" })).toBe("complete");
    expect(kindOf({ date: "2026-06-30" })).toBe("complete");
    expect(
      classifyExtraction(data({ totalAmount: "99,5" }), NOW),
    ).toMatchObject({ record: { amount: "99.5" } });
  });

  it("makes missing optional parts null", () => {
    expect(
      classifyExtraction(
        data({ vendorName: null, currency: "EURO", documentNumber: "" }),
        NOW,
      ),
    ).toMatchObject({
      kind: "complete",
      record: { counterpartyName: null, currency: null, documentNumber: null },
    });
  });
});
