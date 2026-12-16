import { describe, it, expect } from "vitest";
import type { PreparedVatFill } from "@/lib/documents";
import { prepareSourceOverwrite } from "@/lib/documents/source-overwrite";

/**
 * "Use myDATA values" is offered, and runs, only where `prepareSourceOverwrite`
 * says what it would leave on the expense: the record's own lines replace the
 * expense's, in whole cents, the sign comes from the kind of record, and the
 * VAT the record books must agree with those lines.
 */
const fillOf = (total: string, taxAmount: string): PreparedVatFill => ({
  total,
  taxAmount,
  replacement: {
    items: [],
    lines: [],
    subtotal: (Number(total) - Number(taxAmount)).toFixed(2),
    taxAmount,
    total,
  },
  apply: async () => true,
});

const doc = (over: Record<string, unknown> = {}) => ({
  source: "mydata_received",
  kind: "invoice",
  amount: "124.00",
  currency: "EUR",
  bookedVat: "24.00" as string | null,
  matchedExpenseId: null as string | null,
  reviewReason: null as string | null,
  ...over,
});

const expense = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  total: "124.00",
  currencyCode: "EUR",
  ...over,
});

function run(
  over: {
    doc?: Record<string, unknown>;
    expense?: Record<string, unknown> | null;
    fill?: PreparedVatFill | null;
    isPurchase?: boolean;
  } = {},
) {
  return prepareSourceOverwrite({
    doc: doc(over.doc),
    isPurchase: over.isPurchase ?? false,
    expense: over.expense === null ? null : expense(over.expense),
    fill: over.fill === undefined ? fillOf("124.00", "24.00") : over.fill,
  });
}

describe("prepareSourceOverwrite", () => {
  it("offers equal totals with a different VAT, writing the record's lines", () => {
    const result = run({ expense: { total: "124.00" } });
    expect(result).toMatchObject({ total: "124.00", taxAmount: "24.00" });
    expect(result?.replacement.total).toBe("124.00");
  });

  it("offers a record whose lines carry 30 VAT when the record books 30", () => {
    const result = run({
      doc: { bookedVat: "30.00" },
      fill: fillOf("124.00", "30.00"),
    });
    expect(result).toMatchObject({ total: "124.00", taxAmount: "30.00" });
  });

  it("offers a reverse charge record (100 with no VAT) on a typed 124", () => {
    const result = run({
      doc: { amount: "100.00", bookedVat: "0.00" },
      fill: fillOf("100.00", "0.00"),
    });
    expect(result).toMatchObject({ total: "100.00", taxAmount: "0.00" });
  });

  it("offers a zero-total expense, and writes a credit note record negative", () => {
    expect(run({ expense: { total: "0.00" } })).toMatchObject({
      total: "124.00",
    });
    const credit = run({
      doc: { kind: "credit_note" },
      expense: { total: "0.00" },
    });
    expect(credit).toMatchObject({
      total: "-124.00",
      taxAmount: "-24.00",
      credit: true,
    });
  });

  it("keeps a credit note negative on a negative expense", () => {
    const credit = run({
      doc: { kind: "credit_note", amount: "-124.00" },
      expense: { total: "-100.00" },
    });
    expect(credit).toMatchObject({ total: "-124.00", taxAmount: "-24.00" });
  });

  it("accepts the same currency in any case, and a record with none", () => {
    expect(
      run({ doc: { currency: "usd" }, expense: { currencyCode: "USD" } }),
    ).not.toBeNull();
    expect(run({ doc: { currency: null } })).not.toBeNull();
  });

  it("accepts a record linked to this very expense", () => {
    expect(run({ doc: { matchedExpenseId: "e1" } })).not.toBeNull();
  });

  it.each([
    ["a currency mismatch", { doc: { currency: "USD" } }],
    [
      "lines that do not add to the record amount",
      { doc: { amount: "119.00" } },
    ],
    ["a booked VAT the lines do not have", { doc: { bookedVat: "20.00" } }],
    [
      "a record with a review reason",
      { doc: { reviewReason: "base_differs" } },
    ],
    ["an invoice on a credit expense", { expense: { total: "-50.00" } }],
    [
      "a credit note on a positive expense",
      { doc: { kind: "credit_note" }, expense: { total: "50.00" } },
    ],
    [
      "a sale (transmitted, not a purchase)",
      { doc: { source: "mydata_transmitted" } },
    ],
    ["a mail file", { doc: { source: "mailbox" } }],
    ["no expense", { expense: null }],
    ["a record linked to another expense", { doc: { matchedExpenseId: "e2" } }],
    ["no fill from the country", { fill: null }],
  ])("refuses %s", (_name, over) => {
    expect(run(over)).toBeNull();
  });

  it("offers a transmitted record that is a purchase", () => {
    expect(
      run({ doc: { source: "mydata_transmitted" }, isPurchase: true }),
    ).not.toBeNull();
  });
});
