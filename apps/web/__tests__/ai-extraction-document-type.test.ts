import { describe, it, expect } from "vitest";
import {
  buildExtractionSchema,
  normalizeExtractedData,
} from "@/lib/expenses/ai-extraction";

describe("document number and type", () => {
  it("reads the number as text, also when the model sends a number", () => {
    const number = (v: string | number) =>
      normalizeExtractedData({ documentNumber: v }).documentNumber;
    expect(number("A-12")).toBe("A-12");
    expect(number(1042)).toBe("1042");
    expect(normalizeExtractedData({}).documentNumber).toBeNull();
  });

  it.each([
    ["invoice", "invoice"],
    [" Receipt ", "receipt"],
    ["Credit Note", "credit_note"],
    ["credit-note", "credit_note"],
    ["OTHER", "other"],
  ])("normalises %j to %s", (input, expected) => {
    expect(normalizeExtractedData({ documentType: input }).documentType).toBe(
      expected,
    );
  });

  it.each(["bill", "", 7, null, undefined])("turns %j into null", (input) => {
    expect(
      normalizeExtractedData({ documentType: input as string }).documentType,
    ).toBeNull();
  });

  it("accepts both fields in the schema", () => {
    const schema = buildExtractionSchema([]);
    const base = {
      vendorName: null,
      vendorVat: null,
      date: null,
      totalAmount: null,
      netAmount: null,
      vatAmount: null,
      currency: null,
      description: null,
      categoryCode: null,
      lineItems: [],
      paymentStatus: "not_stated",
      paymentProof: "",
      paymentDemand: "",
    };
    expect(
      schema.safeParse({
        ...base,
        documentNumber: "7",
        documentType: "invoice",
      }).success,
    ).toBe(true);
  });

  it("leaves the other fields as they were", () => {
    const out = normalizeExtractedData({
      vendorName: "Acme",
      totalAmount: "12,5",
    });
    expect(out).toMatchObject({ vendorName: "Acme", totalAmount: "12,5" });
  });
});
