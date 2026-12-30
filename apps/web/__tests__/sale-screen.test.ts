import { describe, expect, it } from "vitest";
import { SALE_SCREENS, saleKindOf } from "../app/(app)/invoices/sale-screen";

describe("SALE_SCREENS", () => {
  it("has the invoice screen paths, texts and chips", () => {
    expect(SALE_SCREENS.invoice.path).toBe("/invoices");
    expect(SALE_SCREENS.invoice.api).toBe("/api/invoices");
    expect(SALE_SCREENS.invoice.texts).toBe("invoices");
    expect(SALE_SCREENS.invoice.chips).toEqual([
      "all",
      "draft",
      "open",
      "paid",
      "overdue",
    ]);
  });

  it("has the credit note screen paths, texts and chips", () => {
    expect(SALE_SCREENS.credit_note.path).toBe("/credit-notes");
    expect(SALE_SCREENS.credit_note.api).toBe("/api/credit-notes");
    expect(SALE_SCREENS.credit_note.texts).toBe("creditNotes");
    expect(SALE_SCREENS.credit_note.chips).toEqual([
      "all",
      "draft",
      "issued",
      "void",
    ]);
  });
});

describe("saleKindOf", () => {
  it("maps credit_note to credit_note", () => {
    expect(saleKindOf("credit_note")).toBe("credit_note");
  });

  it("maps invoice to invoice", () => {
    expect(saleKindOf("invoice")).toBe("invoice");
  });

  it("maps anything else to invoice", () => {
    expect(saleKindOf("bill")).toBe("invoice");
  });
});
