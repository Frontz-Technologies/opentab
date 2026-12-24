import { describe, expect, it } from "vitest";
import { balanceOf } from "@/lib/books";

const d = (
  kind: string,
  status: string,
  payable: string,
  paid: string,
  deletedAt: Date | null = null,
) => ({ kind, status, payableTotal: payable, paidTotal: paid, deletedAt });

describe("balanceOf: kind and status are filtered first", () => {
  it.each([
    ["draft invoice", d("invoice", "draft", "124.00", "0.00"), "0.00", null],
    ["void invoice", d("invoice", "void", "124.00", "0.00"), "0.00", null],
    [
      "deleted invoice",
      d("invoice", "issued", "124.00", "0.00", new Date()),
      "0.00",
      null,
    ],
    [
      "credit note",
      d("credit_note", "issued", "124.00", "0.00"),
      "0.00",
      null,
    ],
    ["draft quote", d("quote", "draft", "124.00", "0.00"), "0.00", null],
    [
      "supplier credit",
      d("supplier_credit", "booked", "50.00", "0.00"),
      "0.00",
      null,
    ],
    [
      "fully credited invoice reads credited",
      d("invoice", "issued", "124.00", "0.00"),
      "124.00",
      { openBalance: "0.00", paymentState: "credited" },
    ],
    [
      "partly paid invoice",
      d("invoice", "issued", "124.00", "24.00"),
      "0.00",
      { openBalance: "100.00", paymentState: "partly_paid" },
    ],
    [
      "paid invoice",
      d("invoice", "issued", "124.00", "124.00"),
      "0.00",
      { openBalance: "0.00", paymentState: "paid" },
    ],
    [
      "unpaid bill",
      d("bill", "booked", "124.00", "0.00"),
      "0.00",
      { openBalance: "124.00", paymentState: "unpaid" },
    ],
    [
      "partly credited debit note",
      d("debit_note", "issued", "50.00", "0.00"),
      "20.00",
      { openBalance: "30.00", paymentState: "unpaid" },
    ],
  ])("%s", (_label, doc, credited, expected) => {
    expect(balanceOf(doc, credited)).toEqual(expected);
  });
});
