import { describe, it, expect } from "vitest";
import {
  calculateLineTotal,
  calculateInvoiceTotals,
} from "../lib/invoicing/calculations";

// Amounts are worked out by hand, to the cent, rounding half away from zero.
// Several of these fail with Math.round(n * 100) / 100, because the product
// lands just under the half cent in floating point (8.925 is stored as
// 8.92499999999999982...).

describe("calculateLineTotal rounding (exclusive tax)", () => {
  const cases: {
    name: string;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    net: string;
    tax: string;
    total: string;
  }[] = [
    {
      name: "42.50 x 21% = 8.925 rounds up to 8.93",
      quantity: "1",
      unitPrice: "42.50",
      taxRate: "21.00",
      net: "42.50",
      tax: "8.93",
      total: "51.43",
    },
    {
      name: "net 1.005 rounds up to 1.01",
      quantity: "1",
      unitPrice: "1.005",
      taxRate: "0.00",
      net: "1.01",
      tax: "0.00",
      total: "1.01",
    },
    {
      name: "net 2.675 rounds up to 2.68",
      quantity: "1",
      unitPrice: "2.675",
      taxRate: "0.00",
      net: "2.68",
      tax: "0.00",
      total: "2.68",
    },
    {
      name: "net 10.075 rounds up to 10.08",
      quantity: "1",
      unitPrice: "10.075",
      taxRate: "0.00",
      net: "10.08",
      tax: "0.00",
      total: "10.08",
    },
    {
      name: "quantity 3 x 1.005 = 3.015 rounds up to 3.02",
      quantity: "3",
      unitPrice: "1.005",
      taxRate: "0.00",
      net: "3.02",
      tax: "0.00",
      total: "3.02",
    },
    {
      name: "tax 0.50 x 1% = 0.005 rounds up to 0.01",
      quantity: "1",
      unitPrice: "0.50",
      taxRate: "1.00",
      net: "0.50",
      tax: "0.01",
      total: "0.51",
    },
    {
      name: "below the half stays down: 42.49 x 21% = 8.9229 gives 8.92",
      quantity: "1",
      unitPrice: "42.49",
      taxRate: "21.00",
      net: "42.49",
      tax: "8.92",
      total: "51.41",
    },
    {
      name: "negative: -42.50 x 21% = -8.925 rounds to -8.93",
      quantity: "1",
      unitPrice: "-42.50",
      taxRate: "21.00",
      net: "-42.50",
      tax: "-8.93",
      total: "-51.43",
    },
    {
      name: "negative: net -1.005 rounds to -1.01",
      quantity: "1",
      unitPrice: "-1.005",
      taxRate: "0.00",
      net: "-1.01",
      tax: "0.00",
      total: "-1.01",
    },
    {
      name: "negative quantity: -1 x 2.675 rounds to -2.68",
      quantity: "-1",
      unitPrice: "2.675",
      taxRate: "0.00",
      net: "-2.68",
      tax: "0.00",
      total: "-2.68",
    },
    {
      name: "negative: -10.075 rounds to -10.08",
      quantity: "1",
      unitPrice: "-10.075",
      taxRate: "0.00",
      net: "-10.08",
      tax: "0.00",
      total: "-10.08",
    },
    {
      name: "exact amounts are unchanged: 2 x 100.00 at 24%",
      quantity: "2",
      unitPrice: "100.00",
      taxRate: "24.00",
      net: "200.00",
      tax: "48.00",
      total: "248.00",
    },
  ];

  it.each(cases)("$name", (c) => {
    const r = calculateLineTotal({
      quantity: c.quantity,
      unitPrice: c.unitPrice,
      taxRate: c.taxRate,
      usesInclusiveTax: false,
    });
    expect(r).toEqual({
      netAmount: c.net,
      taxAmount: c.tax,
      lineTotal: c.total,
    });
  });
});

describe("calculateLineTotal rounding (inclusive tax)", () => {
  const cases = [
    // 51.43 / 1.21 = 42.5041..., so net 42.50 and tax 8.93.
    ["51.43", "21.00", "42.50", "8.93"],
    // 0.01 / 2 = 0.005: net rounds up to 0.01, tax 0.00.
    ["0.01", "100.00", "0.01", "0.00"],
    // Negative mirror of the line above: net -0.01, tax 0.00.
    ["-0.01", "100.00", "-0.01", "0.00"],
    // -51.43 / 1.21 = -42.5041...: net -42.50, tax -8.93.
    ["-51.43", "21.00", "-42.50", "-8.93"],
  ];

  it.each(cases)(
    "gross %s at %s%% gives net %s and tax %s",
    (gross, rate, net, tax) => {
      const r = calculateLineTotal({
        quantity: "1",
        unitPrice: gross,
        taxRate: rate,
        usesInclusiveTax: true,
      });
      expect(r).toEqual({ netAmount: net, taxAmount: tax, lineTotal: gross });
    },
  );
});

describe("calculateInvoiceTotals rounding", () => {
  it("sums the rounded lines: three lines of 42.50 at 21%", () => {
    const line = { quantity: "1", unitPrice: "42.50", taxRate: "21.00" };
    // Each line: net 42.50, tax 8.93. Sums: 127.50, 26.79, 154.29.
    expect(calculateInvoiceTotals([line, line, line], false)).toEqual({
      subtotal: "127.50",
      taxAmount: "26.79",
      total: "154.29",
    });
  });

  it("a credit note line mirrors the invoice line", () => {
    const line = { quantity: "1", unitPrice: "-42.50", taxRate: "21.00" };
    expect(calculateInvoiceTotals([line], false)).toEqual({
      subtotal: "-42.50",
      taxAmount: "-8.93",
      total: "-51.43",
    });
  });
});
