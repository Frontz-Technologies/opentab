import { describe, expect, it } from "vitest";
import { toCreditInput, type CreditSource } from "@/lib/invoicing";
import type { CreditFormValues } from "@/lib/entities";
import { creditFormSchema } from "@/lib/entities";

const base = {
  invoiceId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
  issueDate: "2026-12-01",
  reason: "return",
  attemptId: "7b0e2f64-1c1a-4f0e-8a55-2f0d6c1a9b33",
  lines: [
    {
      name: "Work",
      quantity: "2",
      unitPrice: "50.00",
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
} satisfies CreditFormValues;

const source = {
  contactId: "9a2d4e71-5b8c-4f6a-3d0e-1c9b7f5a3e22",
  currencyCode: "USD",
  exchangeRate: "0.92000000",
  pricesIncludeTax: false,
  invoiceId: "2c8e6a13-4d7b-4e9f-8a21-6b3c0d5e7f44",
} satisfies CreditSource;

describe("toCreditInput", () => {
  it("keeps the source rate and links the whole invoice amount", () => {
    const result = toCreditInput(base, source, "EUR");
    expect(result.exchangeRate).toBe("0.92000000");
    expect(result.currencyCode).toBe("USD");
    expect(result.credits).toEqual([{ documentId: source.invoiceId }]);
    expect(result.credits?.[0]).not.toHaveProperty("amount");
  });

  it("omits exchangeRate for the base currency", () => {
    const result = toCreditInput(
      base,
      { ...source, currencyCode: "EUR" },
      "EUR",
    );
    expect("exchangeRate" in result).toBe(false);
  });

  it("keeps pricesIncludeTax from the source", () => {
    const result = toCreditInput(
      base,
      { ...source, pricesIncludeTax: true },
      "EUR",
    );
    expect(result.pricesIncludeTax).toBe(true);
  });

  it("omits credits when the source has no invoice", () => {
    const unlinked = { ...source, invoiceId: undefined };
    const result = toCreditInput(base, unlinked, "EUR");
    expect("credits" in result).toBe(false);
  });

  it("maps blank or missing reasonNote and notes to null", () => {
    const result = toCreditInput(
      { ...base, reasonNote: "   ", notes: "  " },
      source,
      "EUR",
    );
    expect(result.reasonNote).toBeNull();
    expect(result.notes).toBeNull();
  });

  it("does not copy the form invoiceId", () => {
    const result = toCreditInput(
      base,
      { ...source, invoiceId: undefined },
      "EUR",
    );
    expect(result).not.toHaveProperty("invoiceId");
  });
});

describe("creditFormSchema", () => {
  it("refuses an unknown reason", () => {
    expect(
      creditFormSchema.safeParse({ ...base, reason: "gift" }).success,
    ).toBe(false);
  });

  it("refuses an extra key such as currencyCode", () => {
    expect(
      creditFormSchema.safeParse({ ...base, currencyCode: "USD" }).success,
    ).toBe(false);
  });
});

describe("credit line exemption", () => {
  it("maps a zero-rate standard line with an exemption code to category G", () => {
    const result = toCreditInput(
      {
        ...base,
        lines: [
          {
            ...base.lines[0],
            taxRate: "0",
            taxCategory: "standard",
            exemptionReasonCode: "VATEX-EU-G",
          },
        ],
      },
      source,
      "EUR",
    );
    expect(result.lines[0].taxes[0].categoryCode).toBe("G");
  });
});
