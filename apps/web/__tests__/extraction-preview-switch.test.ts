import { describe, it, expect } from "vitest";
import {
  acceptExtractionPreview,
  discardPreview,
  emptyReceiptOrigin,
  recordReceiptOrigin,
  removeReceiptValues,
  type CurrentFormState,
  type ExtractedData,
} from "@/lib/expenses/extraction-preview-state";
import type { LineItem } from "@/components/invoicing/line-items-builder";

const baseState: CurrentFormState = {
  contactId: "",
  supplierName: "",
  supplierVat: "",
  supplierInvoiceNumber: "",
  expenseDate: "2026-04-27",
  currencyCode: "EUR",
  description: "",
  categoryId: "",
  items: [],
  usesInclusiveTax: false,
};
const baseData: ExtractedData = {
  vendorName: null,
  vendorVat: null,
  documentNumber: null,
  date: null,
  currency: null,
  description: null,
  categoryId: null,
  totalAmount: null,
  netAmount: null,
  vatAmount: null,
  lineItems: [],
};
const item = (id: string, over: Partial<LineItem> = {}): LineItem => ({
  id,
  productId: "",
  sortOrder: 0,
  name: id,
  description: "",
  quantity: "1",
  unitPrice: "10.00",
  unit: "",
  taxCategory: "",
  taxRate: "24",
  taxAmount: "0.00",
  lineTotal: "10.00",
  ...over,
});
const accept = (
  state: CurrentFormState,
  built: LineItem[],
  inclusive: boolean,
) =>
  acceptExtractionPreview({
    state,
    defaultCurrency: "EUR",
    defaultTaxRate: "24.00",
    usesInclusiveTax: inclusive,
    supplierMatch: null,
    data: baseData,
    builtItems: built,
  });
const discard = (
  accepted: ReturnType<typeof accept>,
  over: Partial<Parameters<typeof discardPreview>[0]> = {},
) =>
  discardPreview({
    state: accepted.nextState,
    previewFields: new Set(),
    previewLineItems: accepted.previewLineItems,
    snapshot: accepted.snapshot,
    ...over,
  }).nextState;

describe("the receipt's price basis in the preview", () => {
  it("turns the switch on and remembers it was off", () => {
    const { nextState, snapshot } = accept(baseState, [item("a")], true);
    expect(nextState.items.map((l) => l.id)).toEqual(["a"]);
    expect(nextState.usesInclusiveTax).toBe(true);
    expect(snapshot.usesInclusiveTax).toBe(false);
  });

  it("records nothing when the switch already has that value", () => {
    const { snapshot } = accept(baseState, [item("a")], false);
    expect("usesInclusiveTax" in snapshot).toBe(false);
  });

  it("leaves the switch alone when a second fill finds the lines in place", () => {
    const { nextState, snapshot } = accept(
      { ...baseState, items: [item("u")] },
      [],
      true,
    );
    expect(nextState.usesInclusiveTax).toBe(false);
    expect("usesInclusiveTax" in snapshot).toBe(false);
  });

  it("Ignore puts the switch back and removes the receipt's lines", () => {
    const next = discard(accept(baseState, [item("a")], true));
    expect(next.items).toEqual([]);
    expect(next.usesInclusiveTax).toBe(false);
  });

  it("Ignore keeps a switch the user set", () => {
    const next = discard(accept(baseState, [item("a")], true), {
      inclusiveTouched: true,
    });
    expect(next.items).toEqual([]);
    expect(next.usesInclusiveTax).toBe(true);
  });

  it("Ignore keeps a line the user added, and then the switch", () => {
    const accepted = accept(baseState, [item("a")], true);
    const next = discard(accepted, {
      state: { ...accepted.nextState, items: [item("a"), item("u")] },
    });
    expect(next.items.map((l) => l.id)).toEqual(["u"]);
    expect(next.usesInclusiveTax).toBe(true);
  });

  it("Ignore keeps a line the user edited, and then the switch", () => {
    const next = discard(accept(baseState, [item("a")], true), {
      previewLineItems: new Set(),
    });
    expect(next.items.map((l) => l.id)).toEqual(["a"]);
    expect(next.usesInclusiveTax).toBe(true);
  });

  it("Ignore removes the untouched line and keeps the edited one beside it", () => {
    const accepted = accept(baseState, [item("a"), item("e")], true);
    const next = discard(accepted, {
      previewLineItems: new Set(["a"]),
    });
    expect(next.items.map((l) => l.id)).toEqual(["e"]);
    expect(next.usesInclusiveTax).toBe(true);
  });

  it("removing the file puts the switch back unless it was touched or a line stays", () => {
    const accepted = accept(baseState, [item("a")], true);
    const origin = recordReceiptOrigin(emptyReceiptOrigin(), accepted);
    const state = accepted.nextState;
    const removed = removeReceiptValues({ state, origin });
    expect(removed.items).toEqual([]);
    expect(removed.usesInclusiveTax).toBe(false);
    expect(
      removeReceiptValues({ state, origin, inclusiveTouched: true })
        .usesInclusiveTax,
    ).toBe(true);
    const kept = removeReceiptValues({
      state: { ...state, items: [item("a"), item("u")] },
      origin,
    });
    expect(kept.items.map((l) => l.id)).toEqual(["u"]);
    expect(kept.usesInclusiveTax).toBe(true);
  });
});
