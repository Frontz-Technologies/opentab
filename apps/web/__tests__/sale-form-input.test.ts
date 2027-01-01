import { describe, expect, it } from "vitest";
import { saleFormRefusal, toSaleInput } from "@/lib/invoicing/sale-form-input";
import type { SaleFormValues } from "@/lib/entities/sale-form";
import { saleFormSchema } from "@/lib/entities/sale-form";

const base = {
  contactId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
  issueDate: "2026-12-01",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  attemptId: "7b0e2f64-1c1a-4f0e-8a55-2f0d6c1a9b33",
  lines: [
    {
      name: "Work",
      quantity: "2",
      unitPrice: "50.00",
      categoryCode: "S",
      taxRate: "24",
      unitCode: "HUR",
    },
  ],
} satisfies SaleFormValues;

describe("toSaleInput", () => {
  it("omits dueDate when untouched", () => {
    const result = toSaleInput(base, "EUR");
    expect("dueDate" in result).toBe(false);
  });

  it("keeps a cleared due date as null", () => {
    const result = toSaleInput({ ...base, dueDate: null }, "EUR");
    expect(result.dueDate).toBeNull();
  });

  it("keeps a set due date", () => {
    const result = toSaleInput({ ...base, dueDate: "2026-12-31" }, "EUR");
    expect(result.dueDate).toBe("2026-12-31");
  });

  it("omits exchangeRate for the base currency", () => {
    const result = toSaleInput({ ...base, exchangeRate: "1" }, "EUR");
    expect("exchangeRate" in result).toBe(false);
  });

  it("keeps exchangeRate for a foreign currency", () => {
    const result = toSaleInput(
      { ...base, currencyCode: "USD", exchangeRate: "0.92" },
      "EUR",
    );
    expect(result.exchangeRate).toBe("0.92");
  });

  it("omits exchangeRate for a foreign currency without a rate", () => {
    const result = toSaleInput({ ...base, currencyCode: "USD" }, "EUR");
    expect("exchangeRate" in result).toBe(false);
  });

  it("maps blank or missing notes to null and keeps the text as is", () => {
    expect(toSaleInput({ ...base, notes: "   " }, "EUR").notes).toBeNull();
    expect(toSaleInput({ ...base, notes: undefined }, "EUR").notes).toBeNull();
    expect(toSaleInput({ ...base, notes: " Hello " }, "EUR").notes).toBe(
      " Hello ",
    );
  });

  it("maps blank or missing terms to null and keeps the text as is", () => {
    expect(toSaleInput({ ...base, terms: "   " }, "EUR").terms).toBeNull();
    expect(toSaleInput({ ...base, terms: undefined }, "EUR").terms).toBeNull();
    expect(toSaleInput({ ...base, terms: " Hello " }, "EUR").terms).toBe(
      " Hello ",
    );
  });

  it("maps lines through toDocumentLines", () => {
    const result = toSaleInput(base, "EUR");
    expect(result.lines[0]).toMatchObject({
      unitCode: "HUR",
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    });
  });

  it("has no contact snapshot keys", () => {
    const result = toSaleInput(base, "EUR");
    expect(result).not.toHaveProperty("counterpartyName");
    expect(result).not.toHaveProperty("counterpartyTaxId");
    expect(result).not.toHaveProperty("counterpartyCountry");
  });
});

describe("saleFormRefusal", () => {
  const refuse = (change: object) => {
    const r = saleFormSchema.safeParse({ ...base, ...change });
    if (r.success) throw new Error("expected a refusal");
    return saleFormRefusal(r.error.issues);
  };

  it("names a refused contactId", () => {
    expect(refuse({ contactId: "nope" })).toEqual({
      key: "invalidValue",
      field: "contactId",
    });
  });

  it("names a refused issueDate", () => {
    expect(refuse({ issueDate: "2026-13-45" })).toEqual({
      key: "invalidValue",
      field: "issueDate",
    });
  });

  it("names a refused dueDate", () => {
    expect(refuse({ dueDate: "tomorrow" })).toEqual({
      key: "invalidValue",
      field: "dueDate",
    });
  });

  it("names a refused currencyCode", () => {
    expect(refuse({ currencyCode: "eur" })).toEqual({
      key: "invalidValue",
      field: "currencyCode",
    });
  });

  it("names a refused line unit with its line", () => {
    expect(
      refuse({ lines: [{ ...base.lines[0], unitCode: "x".repeat(51) }] }),
    ).toEqual({ key: "invalidValue", line: 1, field: "unitCode" });
  });

  it("leaves an invalid amount without a field", () => {
    expect(refuse({ lines: [{ ...base.lines[0], quantity: "abc" }] })).toEqual({
      key: "invalidAmount",
      line: 1,
    });
  });

  it("maps no lines to noLines", () => {
    expect(refuse({ lines: [] })).toEqual({ key: "noLines" });
  });
});
