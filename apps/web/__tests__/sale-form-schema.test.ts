import { describe, expect, it } from "vitest";
import { saleFormSchema } from "@/lib/entities/sale-form";

const line = {
  name: "Work",
  quantity: "2",
  unitPrice: "50.00",
  categoryCode: "S",
  taxRate: "24",
};

const base = {
  contactId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
  issueDate: "2026-12-01",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  attemptId: "7b0e2f64-1c1a-4f0e-8a55-2f0d6c1a9b33",
  lines: [line],
};

describe("saleFormSchema", () => {
  it("accepts the base", () => {
    expect(saleFormSchema.safeParse(base).success).toBe(true);
  });

  it("accepts dueDate null and keeps it null", () => {
    const result = saleFormSchema.safeParse({ ...base, dueDate: null });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.dueDate).toBeNull();
    }
  });

  it("keeps an absent dueDate absent", () => {
    const result = saleFormSchema.safeParse(base);
    expect(result.success).toBe(true);
    if (result.success) {
      expect("dueDate" in result.data).toBe(false);
    }
  });

  it("refuses an unknown key on the form", () => {
    expect(
      saleFormSchema.safeParse({ ...base, counterpartyName: "Acme" }).success,
    ).toBe(false);
  });

  it("refuses an unknown exemption code and accepts a known one", () => {
    const withLine = (overrides: Record<string, unknown>) => ({
      ...base,
      lines: [{ ...line, ...overrides }],
    });
    expect(
      saleFormSchema.safeParse(withLine({ exemptionReasonCode: "VATEX-EU-X" }))
        .success,
    ).toBe(false);
    expect(
      saleFormSchema.safeParse(withLine({ exemptionReasonCode: "VATEX-EU-G" }))
        .success,
    ).toBe(true);
    expect(
      saleFormSchema.safeParse(withLine({ exemptionCategoryCode: "G" }))
        .success,
    ).toBe(false);
  });

  it("refuses a line without a category or with a unit outside the list", () => {
    for (const wrong of [{ categoryCode: "" }, { unitCode: "BX" }]) {
      expect(
        saleFormSchema.safeParse({ ...base, lines: [{ ...line, ...wrong }] })
          .success,
      ).toBe(false);
    }
  });

  it("accepts a standard line at a low rate", () => {
    expect(
      saleFormSchema.safeParse({
        ...base,
        lines: [{ ...line, categoryCode: "S", taxRate: "9" }],
      }).success,
    ).toBe(true);
  });

  it("refuses a zero exchange rate", () => {
    expect(
      saleFormSchema.safeParse({ ...base, exchangeRate: "0" }).success,
    ).toBe(false);
  });

  it("refuses an empty lines array and more than 1000 lines", () => {
    expect(saleFormSchema.safeParse({ ...base, lines: [] }).success).toBe(
      false,
    );
    expect(
      saleFormSchema.safeParse({
        ...base,
        lines: Array.from({ length: 1001 }, () => line),
      }).success,
    ).toBe(false);
  });

  it("enforces the quantity and unitPrice precision", () => {
    const withLine = (field: string, value: string) => ({
      ...base,
      lines: [{ ...line, [field]: value }],
    });
    expect(
      saleFormSchema.safeParse(withLine("quantity", "1.23456")).success,
    ).toBe(false);
    expect(
      saleFormSchema.safeParse(withLine("quantity", "99999999.9999")).success,
    ).toBe(true);
    expect(
      saleFormSchema.safeParse(withLine("unitPrice", "0.333333")).success,
    ).toBe(true);
    expect(
      saleFormSchema.safeParse(withLine("unitPrice", "0.3333333")).success,
    ).toBe(false);
  });

  it("enforces the taxRate shape", () => {
    const withLine = (taxRate: string) => ({
      ...base,
      lines: [{ ...line, taxRate }],
    });
    expect(saleFormSchema.safeParse(withLine("100")).success).toBe(true);
    expect(saleFormSchema.safeParse(withLine("100.5")).success).toBe(false);
    expect(saleFormSchema.safeParse(withLine("24,5")).success).toBe(false);
  });

  it("refuses an unknown key on a line", () => {
    expect(
      saleFormSchema.safeParse({
        ...base,
        lines: [{ ...line, total: "10.00" }],
      }).success,
    ).toBe(false);
  });
});
