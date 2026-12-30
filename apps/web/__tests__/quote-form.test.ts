import { describe, it, expect } from "vitest";
import { quoteFormSchema } from "@/lib/entities/quote-form";
import { savedFiguresOf, saleFormFigures } from "@/lib/entities";
import { createQuoteSchema } from "@/lib/entities/quote";
import { lineFormErrors } from "@/lib/entities/document-amounts";

const base = {
  contactId: "11111111-1111-4111-8111-111111111111",
  attemptId: "22222222-2222-4222-8222-222222222222",
  issueDate: "2026-04-01",
  validUntil: "2026-04-30",
  currencyCode: "EUR",
  pricesIncludeTax: false,
};
const form = (quantity: string, unitPrice = "1.00") => ({
  ...base,
  lines: [
    {
      name: "Work",
      quantity,
      unitPrice,
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
});

describe("quoteFormSchema", () => {
  it("refuses a quantity that is too long, at the line", () => {
    for (const quantity of ["999999999", "1.12345"]) {
      const r = quoteFormSchema.safeParse(form(quantity));
      expect(r.success).toBe(false);
      expect(r.error?.issues.map((i) => i.path.join("."))).toContain(
        "lines.0.quantity",
      );
    }
  });

  it("takes the largest quantity the schema allows", () => {
    expect(quoteFormSchema.safeParse(form("99999999.9999")).success).toBe(true);
  });
});

describe("savedFiguresOf", () => {
  const line = (quantity: string, unitPrice: string, taxRate: string) => ({
    sortOrder: 0,
    name: "Work",
    description: "",
    quantity,
    unitPrice,
    taxRate,
  });

  it("adds three equal lines with VAT on top", () => {
    const r = savedFiguresOf("EUR")(
      [
        line("1", "33.33", "24"),
        line("1", "33.33", "24"),
        line("1", "33.33", "24"),
      ],
      false,
    );
    expect(r.totals).toEqual({
      subtotal: "99.99",
      taxAmount: "24.00",
      total: "123.99",
    });
  });

  it("reads a price with VAT included as the line total", () => {
    const r = savedFiguresOf("EUR")([line("1", "124.00", "24")], true);
    expect(r.totals).toEqual({
      subtotal: "100.00",
      taxAmount: "24.00",
      total: "124.00",
    });
  });

  it("adds lines with two VAT rates", () => {
    const r = savedFiguresOf("EUR")(
      [line("1", "100.00", "24"), line("1", "50.00", "13")],
      false,
    );
    expect(r.totals).toEqual({
      subtotal: "150.00",
      taxAmount: "30.50",
      total: "180.50",
    });
  });
});

describe("saleFormFigures", () => {
  it("refuses a huge quantity and price together", () => {
    const r = saleFormFigures(
      [
        {
          sortOrder: 0,
          name: "Work",
          description: "",
          quantity: "99999999.9999",
          unitPrice: "9999999999.99",
          taxRate: "24",
        },
      ],
      false,
      "EUR",
    );
    expect(r.errors).not.toBeNull();
  });
});

describe("the form's check before a save", () => {
  // Yen has no minor unit: 9999999999.60 is stored as 10000000000, one digit too many.
  const items = [
    {
      sortOrder: 0,
      name: "Work",
      quantity: "1",
      unitPrice: "9999999999.60",
      taxRate: "0",
    },
  ];
  const check = (currency: string) =>
    lineFormErrors(
      { items, usesInclusiveTax: false },
      undefined,
      savedFiguresOf(currency),
    );

  it("uses the calculation of the save, so both refuse the same quote", () => {
    expect(check("EUR")).toBeNull();
    expect(check("JPY")).not.toBeNull();
    const saved = (currencyCode: string) =>
      createQuoteSchema.safeParse({
        contactId: "11111111-1111-4111-8111-111111111111",
        issueDate: "2026-04-01",
        contactName: "Client",
        usesInclusiveTax: false,
        items,
        currencyCode,
      }).success;
    expect([saved("EUR"), saved("JPY")]).toEqual([true, false]);
  });
});
