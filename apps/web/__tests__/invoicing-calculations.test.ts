import fc from "fast-check";
import { describe, it, expect } from "vitest";
import {
  calculateLineTotal,
  calculateInvoiceTotals,
  type LineItemInput,
} from "../lib/invoicing/calculations";

describe("calculateLineTotal", () => {
  it("calculates exclusive tax line total", () => {
    const result = calculateLineTotal({
      quantity: "2",
      unitPrice: "100.00",
      taxRate: "24.00",
      usesInclusiveTax: false,
    });

    expect(result.netAmount).toBe("200.00");
    expect(result.taxAmount).toBe("48.00");
    expect(result.lineTotal).toBe("248.00");
  });

  it("calculates inclusive tax line total", () => {
    const result = calculateLineTotal({
      quantity: "1",
      unitPrice: "124.00",
      taxRate: "24.00",
      usesInclusiveTax: true,
    });

    expect(result.netAmount).toBe("100.00");
    expect(result.taxAmount).toBe("24.00");
    expect(result.lineTotal).toBe("124.00");
  });

  it("handles zero tax rate", () => {
    const result = calculateLineTotal({
      quantity: "5",
      unitPrice: "10.00",
      taxRate: "0.00",
      usesInclusiveTax: false,
    });

    expect(result.netAmount).toBe("50.00");
    expect(result.taxAmount).toBe("0.00");
    expect(result.lineTotal).toBe("50.00");
  });

  it("handles fractional quantities", () => {
    const result = calculateLineTotal({
      quantity: "1.5",
      unitPrice: "100.00",
      taxRate: "24.00",
      usesInclusiveTax: false,
    });

    expect(result.netAmount).toBe("150.00");
    expect(result.taxAmount).toBe("36.00");
    expect(result.lineTotal).toBe("186.00");
  });

  it("rounds to 2 decimal places", () => {
    const result = calculateLineTotal({
      quantity: "3",
      unitPrice: "33.33",
      taxRate: "24.00",
      usesInclusiveTax: false,
    });

    expect(result.netAmount).toBe("99.99");
    expect(result.taxAmount).toBe("24.00");
    expect(result.lineTotal).toBe("123.99");
  });
});

describe("calculateInvoiceTotals", () => {
  it("sums multiple line items (exclusive tax)", () => {
    const items: LineItemInput[] = [
      { quantity: "2", unitPrice: "100.00", taxRate: "24.00" },
      { quantity: "1", unitPrice: "50.00", taxRate: "13.00" },
    ];

    const result = calculateInvoiceTotals(items, false);

    expect(result.subtotal).toBe("250.00");
    expect(result.taxAmount).toBe("54.50");
    expect(result.total).toBe("304.50");
  });

  it("sums multiple line items (inclusive tax)", () => {
    const items: LineItemInput[] = [
      { quantity: "1", unitPrice: "124.00", taxRate: "24.00" },
      { quantity: "1", unitPrice: "113.00", taxRate: "13.00" },
    ];

    const result = calculateInvoiceTotals(items, true);

    expect(result.subtotal).toBe("200.00");
    expect(result.taxAmount).toBe("37.00");
    expect(result.total).toBe("237.00");
  });

  it("returns zeros for empty items", () => {
    const result = calculateInvoiceTotals([], false);

    expect(result.subtotal).toBe("0.00");
    expect(result.taxAmount).toBe("0.00");
    expect(result.total).toBe("0.00");
  });

  it("handles mixed tax rates", () => {
    const items: LineItemInput[] = [
      { quantity: "1", unitPrice: "100.00", taxRate: "24.00" },
      { quantity: "1", unitPrice: "100.00", taxRate: "13.00" },
      { quantity: "1", unitPrice: "100.00", taxRate: "0.00" },
    ];

    const result = calculateInvoiceTotals(items, false);

    expect(result.subtotal).toBe("300.00");
    expect(result.taxAmount).toBe("37.00");
    expect(result.total).toBe("337.00");
  });

  // Inclusive tax edge cases
  it("inclusive tax: back-calculates correctly for 13% reduced rate", () => {
    const result = calculateLineTotal({
      quantity: "1",
      unitPrice: "56.50",
      taxRate: "13.00",
      usesInclusiveTax: true,
    });

    expect(result.netAmount).toBe("50.00");
    expect(result.taxAmount).toBe("6.50");
    expect(result.lineTotal).toBe("56.50");
  });

  it("inclusive tax: handles multiple quantities", () => {
    const result = calculateLineTotal({
      quantity: "3",
      unitPrice: "124.00",
      taxRate: "24.00",
      usesInclusiveTax: true,
    });

    // gross = 3 * 124 = 372.00
    // net = 372 / 1.24 = 300.00
    // tax = 372 - 300 = 72.00
    expect(result.netAmount).toBe("300.00");
    expect(result.taxAmount).toBe("72.00");
    expect(result.lineTotal).toBe("372.00");
  });

  it("inclusive tax: multi-line with mixed rates sums correctly", () => {
    const items: LineItemInput[] = [
      { quantity: "2", unitPrice: "62.00", taxRate: "24.00" },
      { quantity: "1", unitPrice: "6.36", taxRate: "6.00" },
    ];

    const result = calculateInvoiceTotals(items, true);

    // Line 1: gross=124, net=100, tax=24
    // Line 2: gross=6.36, net=6, tax=0.36
    expect(result.subtotal).toBe("106.00");
    expect(result.taxAmount).toBe("24.36");
    expect(result.total).toBe("130.36");
  });

  // Multi-line item operations
  it("handles removing middle item from 3 items", () => {
    const items: LineItemInput[] = [
      { quantity: "1", unitPrice: "100.00", taxRate: "24.00" },
      { quantity: "1", unitPrice: "200.00", taxRate: "24.00" },
      { quantity: "1", unitPrice: "300.00", taxRate: "24.00" },
    ];

    const totalWith3 = calculateInvoiceTotals(items, false);
    expect(totalWith3.subtotal).toBe("600.00");
    expect(totalWith3.total).toBe("744.00");

    // Remove middle item
    const withoutMiddle = [items[0], items[2]];
    const totalWith2 = calculateInvoiceTotals(withoutMiddle, false);
    expect(totalWith2.subtotal).toBe("400.00");
    expect(totalWith2.total).toBe("496.00");
  });

  it("handles 5+ line items with different tax rates", () => {
    const items: LineItemInput[] = [
      { quantity: "10", unitPrice: "85.00", taxRate: "24.00" },
      { quantity: "1", unitPrice: "500.00", taxRate: "13.00" },
      { quantity: "5", unitPrice: "12.50", taxRate: "24.00" },
      { quantity: "1", unitPrice: "2500.00", taxRate: "0.00" },
      { quantity: "3", unitPrice: "45.00", taxRate: "6.00" },
    ];

    const result = calculateInvoiceTotals(items, false);

    // Line 1: 850 + 204 = 1054
    // Line 2: 500 + 65 = 565
    // Line 3: 62.50 + 15 = 77.50
    // Line 4: 2500 + 0 = 2500
    // Line 5: 135 + 8.10 = 143.10
    expect(result.subtotal).toBe("4047.50");
    expect(result.taxAmount).toBe("292.10");
    expect(result.total).toBe("4339.60");
  });

  it("single item invoice calculates correctly", () => {
    const items: LineItemInput[] = [
      { quantity: "1", unitPrice: "1000.00", taxRate: "24.00" },
    ];

    const result = calculateInvoiceTotals(items, false);

    expect(result.subtotal).toBe("1000.00");
    expect(result.taxAmount).toBe("240.00");
    expect(result.total).toBe("1240.00");
  });
});

describe("invoice totals property tests", () => {
  const SEED = 731731;
  const NUM_RUNS = 1000;

  function fmt(units: number, scale: number): string {
    const s = String(units).padStart(scale + 1, "0");
    return s.slice(0, s.length - scale) + "." + s.slice(s.length - scale);
  }

  function trim(s: string): string {
    if (!s.includes(".")) return s;
    return s.replace(/0+$/, "").replace(/\.$/, "");
  }

  function toCents(s: string): bigint {
    return BigInt(s.replace(".", ""));
  }

  const lineArb = fc.record({
    q: fc.oneof(
      fc.integer({ min: 0, max: 1000000 }),
      fc.constantFrom(5000, 50, 2500),
    ),
    p: fc.oneof(
      fc.integer({ min: 0, max: 1000000 }),
      fc.constantFrom(5, 15, 25, 150, 1),
    ),
    r: fc.oneof(
      fc.constantFrom(0, 600, 1300, 2400, 2000, 2100, 500),
      fc.integer({ min: 0, max: 3000 }),
    ),
    trimmed: fc.boolean(),
  });

  function toItem(l: { q: number; p: number; r: number; trimmed: boolean }) {
    return {
      quantity: l.trimmed ? trim(fmt(l.q, 4)) : fmt(l.q, 4),
      unitPrice: l.trimmed ? trim(fmt(l.p, 2)) : fmt(l.p, 2),
      taxRate: l.trimmed ? trim(fmt(l.r, 2)) : fmt(l.r, 2),
    };
  }

  it("invoice totals are consistent with line totals", () => {
    const two = BigInt(2);
    const unit = BigInt(10000);
    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        (lines, inclusive) => {
          const items = lines.map(toItem);
          const results = items.map((item) =>
            calculateLineTotal({ ...item, usesInclusiveTax: inclusive }),
          );
          const invoice = calculateInvoiceTotals(items, inclusive);
          const sum = (pick: (r: (typeof results)[number]) => string) =>
            results.reduce((a, r) => a + toCents(pick(r)), BigInt(0));

          expect(sum((r) => r.lineTotal)).toBe(toCents(invoice.total));
          expect(sum((r) => r.netAmount)).toBe(toCents(invoice.subtotal));
          expect(sum((r) => r.taxAmount)).toBe(toCents(invoice.taxAmount));

          lines.forEach((l, i) => {
            const net = toCents(results[i].netAmount);
            const tax = toCents(results[i].taxAmount);
            const total = toCents(results[i].lineTotal);
            const q = BigInt(l.q);
            const p = BigInt(l.p);
            const r = BigInt(l.r);
            expect(net + tax).toBe(total);

            const amount = inclusive ? total : net;
            // Half away from zero on non-negative inputs: the rounded value
            // is within (-half, +half] of the exact one, so a tie rounded
            // down fails.
            const halfUp = (d: bigint, half: bigint) => d > -half && d <= half;
            // Half-up value of num/den, only used to word the failure message.
            const expectedHalfUp = (num: bigint, den: bigint) =>
              (two * num + den) / (two * den);
            const money = (cents: bigint) =>
              (cents < BigInt(0) ? "-" : "") +
              fmt(Number(cents < BigInt(0) ? -cents : cents), 2);
            const label = `Line ${i + 1}`;
            const rate = `${items[i].taxRate}%`;
            expect(
              halfUp(two * unit * amount - two * q * p, unit),
              `${label}: line amount for ${items[i].quantity} x ${items[i].unitPrice} must round half-up to ${money(expectedHalfUp(q * p, unit))}; got ${money(amount)}`,
            ).toBe(true);
            if (inclusive) {
              expect(
                halfUp(two * (unit + r) * net - two * amount * unit, unit + r),
                `${label}: inclusive net on ${money(amount)} at ${rate} must round half-up to ${money(expectedHalfUp(amount * unit, unit + r))}; got ${money(net)}`,
              ).toBe(true);
            } else {
              expect(
                halfUp(two * unit * tax - two * amount * r, unit),
                `${label}: exclusive VAT on ${money(amount)} at ${rate} must round half-up to ${money(expectedHalfUp(amount * r, unit))}; got ${money(tax)}`,
              ).toBe(true);
            }
          });
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});

describe("rounding known answers", () => {
  const line = (
    quantity: string,
    unitPrice: string,
    taxRate: string,
    usesInclusiveTax: boolean,
  ) => calculateLineTotal({ quantity, unitPrice, taxRate, usesInclusiveTax });

  it("inclusive qty 0.5 x 0.15 at 24% shows 0.08, two lines 0.16", () => {
    expect(line("0.5", "0.15", "24.00", true).lineTotal).toBe("0.08");
    const item = { quantity: "0.5", unitPrice: "0.15", taxRate: "24.00" };
    expect(calculateInvoiceTotals([item, item], true).total).toBe("0.16");
  });

  it("exclusive 42.50 at 21% gives tax 8.93", () => {
    const r = line("1", "42.50", "21", false);
    expect(r.taxAmount).toBe("8.93");
    expect(r.lineTotal).toBe("51.43");
  });

  it("rounds a negative half cent away from zero", () => {
    expect(line("-0.5", "0.15", "0", false).lineTotal).toBe("-0.08");
  });

  it("rounds under half a cent to 0.00 and a tie up", () => {
    expect(line("0.0049", "1.00", "0", false).lineTotal).toBe("0.00");
    expect(line("0.005", "1.00", "0", false).lineTotal).toBe("0.01");
  });
});
