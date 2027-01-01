import { describe, it, expect } from "vitest";
import { buildAutofilledLineItems } from "../lib/expenses/autofill-line-items";

describe("buildAutofilledLineItems — recomputes tax/line totals (#autofill-calc)", () => {
  it("populates taxAmount and lineTotal for each extracted line item (tax-exclusive)", () => {
    const items = buildAutofilledLineItems({
      lineItems: [
        {
          name: "ΠΥΡΟΣΒΕΣΤΗΡΑΣ",
          quantity: "1",
          unitPrice: "21.16",
          taxRate: "24",
        },
        {
          name: "ΚΟΥΒΕΡΤΑ 1.5x1.5",
          quantity: "1",
          unitPrice: "9.73",
          taxRate: "24",
        },
        {
          name: "ΚΟΥΒΕΡΤΑ 0.9x0.9",
          quantity: "1",
          unitPrice: "5.4",
          taxRate: "24",
        },
      ],
      usesInclusiveTax: false,
      currency: "EUR",
    });

    expect(items).toHaveLength(3);
    expect(items[0].taxAmount).toBe("5.08");
    expect(items[0].lineTotal).toBe("26.24");
    // 36.29 x 24% = 8.71 in all: the rows share it.
    expect(items[1].taxAmount).toBe("2.33");
    expect(items[1].lineTotal).toBe("12.06");
    expect(items[2].taxAmount).toBe("1.30");
    expect(items[2].lineTotal).toBe("6.70");
  });

  it("keeps explicit zero VAT when the invoice total matches the net amount", () => {
    const items = buildAutofilledLineItems({
      lineItems: [
        {
          name: "Software subscription",
          quantity: "1",
          unitPrice: "20.00",
          taxRate: "0",
        },
      ],
      totalAmount: "20.00",
      usesInclusiveTax: false,
      currency: "EUR",
    });

    expect(items[0]).toMatchObject({
      taxRate: "0",
      taxAmount: "0.00",
      lineTotal: "20.00",
    });
  });

  it.each(["", "  ", null])(
    "leaves the rate empty when the document shows none (%j)",
    (taxRate) => {
      const items = buildAutofilledLineItems({
        lineItems: [
          { name: "ΠΥΡΟΣΒΕΣΤΗΡΑΣ", quantity: "1", unitPrice: "20", taxRate },
        ],
        usesInclusiveTax: true,
        currency: "EUR",
      });

      // Not 0%: the row says "not on the document" until the user picks one.
      expect(items[0]).toMatchObject({
        taxRate: "",
        taxAmount: "0.00",
        lineTotal: "20.00",
      });
    },
  );

  it("handles inclusive-tax totals by extracting tax from gross", () => {
    const items = buildAutofilledLineItems({
      lineItems: [
        { name: "Inc", quantity: "1", unitPrice: "124", taxRate: "24" },
      ],
      usesInclusiveTax: true,
      currency: "EUR",
    });
    expect(items[0].lineTotal).toBe("124.00");
    expect(items[0].taxAmount).toBe("24.00");
  });

  it("seeds an ids, sortOrder and required blank fields on each item", () => {
    const items = buildAutofilledLineItems({
      lineItems: [{ name: "A", quantity: "1", unitPrice: "5", taxRate: "24" }],
      usesInclusiveTax: false,
      currency: "EUR",
    });
    expect(typeof items[0].id).toBe("string");
    expect(items[0].id.length).toBeGreaterThan(0);
    expect(items[0].sortOrder).toBe(0);
    expect(items[0].productId).toBe("");
    expect(items[0].description).toBe("");
    expect(items[0].unitCode).toBe("");
    expect(items[0].categoryCode).toBe("S");
  });
});

describe("buildAutofilledLineItems — single-item fallback from totalAmount", () => {
  it("produces one line priced at the printed total with no rate", () => {
    const items = buildAutofilledLineItems({
      lineItems: [],
      totalAmount: "45.00",
      description: "Πέμπτη Εκτύπωση",
      usesInclusiveTax: false,
      currency: "EUR",
    });
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("Πέμπτη Εκτύπωση");
    expect(items[0].quantity).toBe("1");
    expect(items[0].unitPrice).toBe("45.00");
    expect(items[0].taxRate).toBe("");
    expect(items[0].taxAmount).toBe("0.00");
    expect(items[0].lineTotal).toBe("45.00");
  });

  it("returns an empty list when neither lineItems nor totalAmount is present", () => {
    const items = buildAutofilledLineItems({
      lineItems: [],
      usesInclusiveTax: false,
      currency: "EUR",
    });
    expect(items).toEqual([]);
  });
});

describe("buildAutofilledLineItems — total-only line reads the total as the decision does", () => {
  const total = (totalAmount: string | null, usesInclusiveTax = true) =>
    buildAutofilledLineItems({
      lineItems: [],
      totalAmount,
      usesInclusiveTax,
      currency: "EUR",
    });

  it.each([
    ["45,50", "45.50"],
    ["1 234,50", "1234.50"],
    ["1,234.50", ""],
    ["1.234,50", ""],
    ["45.50", "45.50"],
  ])("%s", (text, price) => {
    const items = total(text);
    if (price === "") return expect(items).toEqual([]);
    expect(items).toHaveLength(1);
    expect(items[0].unitPrice).toBe(price);
    // Prices include VAT: the line total is the printed total.
    expect(items[0].lineTotal).toBe(price);
  });

  it.each([null, "", "  "])("gives no line for %j", (text) => {
    expect(total(text)).toEqual([]);
  });
});
