import { describe, it, expect } from "vitest";
import { cardHref } from "@/app/(app)/documents/card-href";

describe("cardHref", () => {
  it.each([
    [{ expenseId: null, invoiceId: null, creditNoteId: null }, null],
    [
      { expenseId: null, invoiceId: null, creditNoteId: "c1" },
      "/credit-notes/c1",
    ],
    [{ expenseId: null, invoiceId: "i1", creditNoteId: "c1" }, "/invoices/i1"],
    [{ expenseId: "e1", invoiceId: "i1", creditNoteId: "c1" }, "/expenses/e1"],
    [{ expenseId: "e1", invoiceId: null, creditNoteId: null }, "/expenses/e1"],
  ])("%j -> %s", (row, expected) => {
    expect(cardHref(row)).toBe(expected);
  });
});
