import { describe, expect, it } from "vitest";
import {
  saleDueBefore,
  saleDueDate,
  saleFormValues,
  saleRateMissing,
} from "@/app/(app)/invoices/new/sale-form-values";
import type { SaleFormState } from "@/app/(app)/invoices/new/sale-form-values";
import { saleFormSchema } from "@/lib/entities";

const baseState: SaleFormState = {
  contactId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
  issueDate: "2026-12-01",
  dueDate: undefined,
  currencyCode: "EUR",
  exchangeRate: "",
  pricesIncludeTax: false,
  notes: "",
  terms: "",
  attemptId: "7b0e2f64-1c1a-4f0e-8a55-2f0d6c1a9b33",
  items: [
    {
      id: "i1",
      productId: "",
      sortOrder: 0,
      name: "Work",
      description: "",
      quantity: "2",
      unitPrice: "50.00",
      unit: "",
      taxCategory: "standard",
      taxRate: "24",
      taxAmount: "24.00",
      lineTotal: "124.00",
    },
  ],
};

describe("saleDueDate", () => {
  it("adds payment terms days to the issue date when the user did not touch it", () => {
    expect(saleDueDate("2026-12-01", undefined, 30)).toBe("2026-12-31");
    expect(saleDueDate("2026-12-02", undefined, 30)).toBe("2027-01-01");
    expect(saleDueDate("2026-12-01", undefined, 0)).toBe("2026-12-01");
  });

  it("returns empty when there are no payment terms and no user value", () => {
    expect(saleDueDate("2026-12-01", undefined, null)).toBe("");
  });

  it("prefers the user's value, including a cleared one", () => {
    expect(saleDueDate("2026-12-01", "", 30)).toBe("");
    expect(saleDueDate("2026-12-01", "2026-12-15", 30)).toBe("2026-12-15");
  });
});

describe("saleFormValues", () => {
  it("maps the base state without dueDate or exchangeRate keys", () => {
    const result = saleFormValues(baseState, "EUR");
    expect("dueDate" in result).toBe(false);
    expect(result.lines).toEqual([
      {
        productId: null,
        name: "Work",
        description: null,
        quantity: "2",
        unitPrice: "50.00",
        unit: null,
        taxCategory: "standard",
        taxRate: "24",
      },
    ]);
    expect(saleFormSchema.safeParse(result).success).toBe(true);
  });

  it("sends dueDate null when cleared, the date when set", () => {
    expect(saleFormValues({ ...baseState, dueDate: "" }, "EUR").dueDate).toBe(
      null,
    );
    expect(
      saleFormValues({ ...baseState, dueDate: "2026-12-31" }, "EUR").dueDate,
    ).toBe("2026-12-31");
  });

  it("includes exchangeRate only for a different currency with a rate", () => {
    const usd = { ...baseState, currencyCode: "USD" };
    expect(
      saleFormValues({ ...usd, exchangeRate: "0.92" }, "EUR").exchangeRate,
    ).toBe("0.92");
    expect("exchangeRate" in saleFormValues(usd, "EUR")).toBe(false);
    expect(
      "exchangeRate" in
        saleFormValues({ ...baseState, exchangeRate: "0.92" }, "EUR"),
    ).toBe(false);
  });

  it("passes through product, unit and text fields unchanged", () => {
    const result = saleFormValues(
      {
        ...baseState,
        pricesIncludeTax: true,
        notes: "Thanks",
        terms: "Net 30",
        items: [
          {
            ...baseState.items[0],
            productId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a12",
            description: "Hosting",
            unit: "month",
          },
        ],
      },
      "EUR",
    );
    expect(result.lines[0]).toMatchObject({
      productId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a12",
      description: "Hosting",
      unit: "month",
    });
    expect(result.pricesIncludeTax).toBe(true);
    expect(result.notes).toBe("Thanks");
    expect(result.terms).toBe("Net 30");
  });
});

describe("saleDueBefore and saleRateMissing", () => {
  it("saleDueBefore is true only when both dates are set and due is earlier", () => {
    expect(saleDueBefore("2026-11-30", "2026-12-01")).toBe(true);
    expect(saleDueBefore("2026-12-01", "2026-12-01")).toBe(false);
    expect(saleDueBefore("2026-12-31", "2026-12-01")).toBe(false);
    expect(saleDueBefore("", "2026-12-01")).toBe(false);
    expect(saleDueBefore("2026-11-30", "")).toBe(false);
  });

  it("saleRateMissing is true for a foreign currency without a usable rate", () => {
    expect(saleRateMissing("", "EUR", "EUR")).toBe(false);
    expect(saleRateMissing("", "USD", "EUR")).toBe(true);
    expect(saleRateMissing("0", "USD", "EUR")).toBe(true);
    expect(saleRateMissing("0.92", "USD", "EUR")).toBe(false);
    expect(saleRateMissing("0.123456789", "USD", "EUR")).toBe(true);
    expect(saleRateMissing("12345678901", "USD", "EUR")).toBe(true);
    expect(saleRateMissing("1.5", "USD", "EUR")).toBe(false);
  });
});
