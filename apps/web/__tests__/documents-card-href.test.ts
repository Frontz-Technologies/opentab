import { describe, it, expect } from "vitest";
import { cardHref } from "@/app/(app)/documents/card-href";

describe("cardHref", () => {
  it.each([
    [{ documentId: null, documentKind: null }, null],
    [{ documentId: "c1", documentKind: "credit_note" }, "/credit-notes/c1"],
    [{ documentId: "i1", documentKind: "invoice" }, "/invoices/i1"],
    [{ documentId: "e1", documentKind: "bill" }, "/expenses/e1"],
    [{ documentId: "s1", documentKind: "supplier_credit" }, "/expenses/s1"],
  ] as const)("%j -> %s", (row, expected) => {
    expect(cardHref(row)).toBe(expected);
  });
});
