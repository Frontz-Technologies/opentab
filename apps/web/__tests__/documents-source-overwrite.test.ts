import { describe, it, expect } from "vitest";
import type { Document, InboxItem } from "@opentab/db/schema";
import type { PreparedVatFill } from "@/lib/inbox";
import { billSourceChange } from "@/lib/inbox/bill-source";

/**
 * Guards "Use myDATA values": the record's lines may replace a bill's only when
 * kind, currency, amount and booked VAT agree; amounts are signed as the bill.
 */
const fillOf = (total: string, taxAmount: string): PreparedVatFill => ({
  total,
  taxAmount,
  content: { mode: "recorded", lines: [] },
});

const record = (over: Record<string, unknown> = {}) =>
  ({
    source: "mydata_received",
    direction: "purchase",
    kind: "invoice",
    amount: "124.00",
    currency: "EUR",
    bookedVat: "24.00",
    reviewReason: null,
    ...over,
  }) as unknown as InboxItem;

const bill = (over: Record<string, unknown> = {}) =>
  ({
    id: "bill-1",
    kind: "bill",
    payableTotal: "124.00",
    withholdingTotal: "0.00",
    vatTotal: "24.00",
    currencyCode: "EUR",
    ...over,
  }) as unknown as Document;

function run(
  over: {
    record?: Record<string, unknown>;
    bill?: Record<string, unknown>;
    fill?: PreparedVatFill | null;
  } = {},
) {
  return billSourceChange(
    record(over.record),
    bill(over.bill),
    over.fill === undefined ? fillOf("124.00", "24.00") : over.fill,
  );
}

describe("billSourceChange", () => {
  it("offers equal totals with a different VAT", () => {
    expect(run({ bill: { vatTotal: "14.27" } })?.change).toStrictEqual({
      expenseTotal: "124.00",
      expenseVat: "14.27",
      recordTotal: "124.00",
      recordVat: "24.00",
    });
  });

  it("offers a record whose lines carry 30 VAT when the record books 30", () => {
    const result = run({
      record: { bookedVat: "30.00" },
      fill: fillOf("124.00", "30.00"),
    });
    expect(result?.change).toMatchObject({
      recordTotal: "124.00",
      recordVat: "30.00",
    });
  });

  it("offers a reverse charge record (100 with no VAT) on a typed 124", () => {
    const result = run({
      record: { amount: "100.00", bookedVat: "0.00" },
      fill: fillOf("100.00", "0.00"),
    });
    expect(result?.change).toMatchObject({
      recordTotal: "100.00",
      recordVat: "0.00",
    });
  });

  it("offers a zero-total bill, and shows a supplier credit negative", () => {
    expect(
      run({ bill: { payableTotal: "0.00", vatTotal: "0.00" } })?.change,
    ).toMatchObject({ recordTotal: "124.00" });
    const credit = run({
      record: { kind: "credit_note" },
      bill: { kind: "supplier_credit", payableTotal: "100.00" },
    });
    expect(credit?.change).toMatchObject({
      expenseTotal: "-100.00",
      recordTotal: "-124.00",
      recordVat: "-24.00",
    });
  });

  it("accepts the same currency in any case, and a record with none", () => {
    expect(
      run({ record: { currency: "usd" }, bill: { currencyCode: "USD" } }),
    ).not.toBeNull();
    expect(run({ record: { currency: null } })).not.toBeNull();
  });

  it.each([
    ["a currency mismatch", { record: { currency: "USD" } }],
    [
      "lines that do not add to the record amount",
      { record: { amount: "119.00" } },
    ],
    ["a booked VAT the lines do not have", { record: { bookedVat: "20.00" } }],
    [
      "a record with a review reason",
      { record: { reviewReason: "base_differs" } },
    ],
    ["an invoice on a supplier credit", { bill: { kind: "supplier_credit" } }],
    ["a credit note on a bill", { record: { kind: "credit_note" } }],
    [
      "a sale (transmitted, not a purchase)",
      { record: { source: "mydata_transmitted", direction: "sale" } },
    ],
    ["a mail file", { record: { source: "mailbox" } }],
    ["a record with no amount", { record: { amount: null } }],
    [
      "a record cancelled at the source",
      { record: { rawPayloadJson: { cancelledByMark: "400000000000099" } } },
    ],
    ["no fill from the country", { fill: null }],
  ])("refuses %s", (_name, over) => {
    expect(run(over)).toBeNull();
  });

  it("accepts a record linked to this very bill", () => {
    expect(run({ record: { documentId: "bill-1" } })).not.toBeNull();
  });

  it("refuses a record linked to another bill", () => {
    expect(run({ record: { documentId: "bill-2" } })).toBeNull();
  });

  it("offers a transmitted record that is a purchase", () => {
    expect(run({ record: { source: "mydata_transmitted" } })).not.toBeNull();
  });
});
