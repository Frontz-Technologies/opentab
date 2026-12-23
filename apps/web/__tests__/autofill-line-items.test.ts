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
      defaultTaxRate: "24",
      usesInclusiveTax: false,
    });

    expect(items).toHaveLength(3);
    expect(items[0].taxAmount).toBe("5.08");
    expect(items[0].lineTotal).toBe("26.24");
    expect(items[1].taxAmount).toBe("2.34");
    expect(items[1].lineTotal).toBe("12.07");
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
      defaultTaxRate: "24",
      usesInclusiveTax: false,
    });

    expect(items[0]).toMatchObject({
      taxRate: "0",
      taxAmount: "0.00",
      lineTotal: "20.00",
    });
  });

  it.each(["", "  ", null])(
    "uses the Greek default when the receipt VAT rate is unreadable (%j)",
    (taxRate) => {
      const items = buildAutofilledLineItems({
        lineItems: [
          { name: "ΠΥΡΟΣΒΕΣΤΗΡΑΣ", quantity: "1", unitPrice: "20", taxRate },
        ],
        totalAmount: "24.80",
        defaultTaxRate: "24",
        usesInclusiveTax: false,
      });

      expect(items[0]).toMatchObject({
        taxRate: "24",
        taxAmount: "4.80",
        lineTotal: "24.80",
      });
    },
  );

  it("handles inclusive-tax totals by extracting tax from gross", () => {
    const items = buildAutofilledLineItems({
      lineItems: [
        { name: "Inc", quantity: "1", unitPrice: "124", taxRate: "24" },
      ],
      defaultTaxRate: "24",
      usesInclusiveTax: true,
    });
    expect(items[0].lineTotal).toBe("124.00");
    expect(items[0].taxAmount).toBe("24.00");
  });

  it("seeds an ids, sortOrder and required blank fields on each item", () => {
    const items = buildAutofilledLineItems({
      lineItems: [{ name: "A", quantity: "1", unitPrice: "5", taxRate: "24" }],
      defaultTaxRate: "24",
      usesInclusiveTax: false,
    });
    expect(typeof items[0].id).toBe("string");
    expect(items[0].id.length).toBeGreaterThan(0);
    expect(items[0].sortOrder).toBe(0);
    expect(items[0].productId).toBe("");
    expect(items[0].description).toBe("");
    expect(items[0].unit).toBe("");
    expect(items[0].taxCategory).toBe("");
  });
});

describe("buildAutofilledLineItems — single-item fallback from totalAmount", () => {
  it("produces one line priced at totalAmount with defaultTaxRate computed", () => {
    const items = buildAutofilledLineItems({
      lineItems: [],
      totalAmount: "45.00",
      description: "Πέμπτη Εκτύπωση",
      defaultTaxRate: "24",
      usesInclusiveTax: false,
    });
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("Πέμπτη Εκτύπωση");
    expect(items[0].quantity).toBe("1");
    expect(items[0].unitPrice).toBe("45.00");
    expect(items[0].taxRate).toBe("24");
    expect(items[0].taxAmount).toBe("10.80");
    expect(items[0].lineTotal).toBe("55.80");
  });

  it("returns an empty list when neither lineItems nor totalAmount is present", () => {
    const items = buildAutofilledLineItems({
      lineItems: [],
      defaultTaxRate: "24",
      usesInclusiveTax: false,
    });
    expect(items).toEqual([]);
  });
});

describe("buildAutofilledLineItems — total-only line reads the total as the decision does", () => {
  const total = (totalAmount: string | null, usesInclusiveTax = true) =>
    buildAutofilledLineItems({
      lineItems: [],
      totalAmount,
      defaultTaxRate: "24",
      usesInclusiveTax,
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
