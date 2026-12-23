import { describe, it, expect } from "vitest";
import {
  acceptExtractionPreview,
  discardPreview,
  exitFieldPreview,
  exitItemPreview,
  releaseSupplierPreview,
  recordReceiptOrigin,
  emptyReceiptOrigin,
  removeReceiptValues,
  recordVatMatch,
  type CurrentFormState,
  type ExtractedData,
  type PreviewableFieldName,
  type Snapshot,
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

const baseExtraction: ExtractedData = {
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

describe("acceptExtractionPreview", () => {
  it("returns empty preview state when extraction has no data", () => {
    const result = acceptExtractionPreview({
      state: baseState,
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: baseExtraction,
      builtItems: [],
    });

    expect(result.previewFields.size).toBe(0);
    expect(result.previewLineItems.size).toBe(0);
    expect(result.snapshot).toEqual({});
    expect(result.nextState).toEqual(baseState);
  });

  it("previews supplierName when vendor present and no contactId set", () => {
    const result = acceptExtractionPreview({
      state: baseState,
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: { ...baseExtraction, vendorName: "Acme Inc" },
      builtItems: [],
    });

    expect(result.previewFields.has("supplierName")).toBe(true);
    expect(result.previewFields.has("contactId")).toBe(false);
    expect(result.snapshot.supplierName).toBe("");
    expect(result.nextState.supplierName).toBe("Acme Inc");
  });

  it("previews contactId from supplierMatch (not supplierName)", () => {
    const result = acceptExtractionPreview({
      state: baseState,
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: { contactId: "contact-uuid-1" },
      data: { ...baseExtraction, vendorName: "Acme Inc" },
      builtItems: [],
    });

    expect(result.previewFields.has("contactId")).toBe(true);
    expect(result.previewFields.has("supplierName")).toBe(false);
    expect(result.snapshot.contactId).toBe("");
    expect(result.nextState.contactId).toBe("contact-uuid-1");
  });

  it("previews supplierVat when vendorVat present and free-input mode", () => {
    const result = acceptExtractionPreview({
      state: baseState,
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: { ...baseExtraction, vendorVat: "EL094014233" },
      builtItems: [],
    });

    expect(result.previewFields.has("supplierVat")).toBe(true);
    expect(result.snapshot.supplierVat).toBe("");
    expect(result.nextState.supplierVat).toBe("EL094014233");
  });

  it("does not preview vendorVat→supplierVat when contactId is set", () => {
    const result = acceptExtractionPreview({
      state: { ...baseState, contactId: "user-picked-uuid" },
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: { ...baseExtraction, vendorVat: "EL094014233" },
      builtItems: [],
    });

    expect(result.previewFields.has("supplierVat")).toBe(false);
    expect(result.nextState.supplierVat).toBe("");
  });

  it("does not preview vendorVat→supplierVat when user already typed one", () => {
    const result = acceptExtractionPreview({
      state: { ...baseState, supplierVat: "BE0000000000" },
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: { ...baseExtraction, vendorVat: "EL094014233" },
      builtItems: [],
    });

    expect(result.previewFields.has("supplierVat")).toBe(false);
    expect(result.nextState.supplierVat).toBe("BE0000000000");
  });

  it("does not preview vendorName→supplierName when contactId is already set", () => {
    const result = acceptExtractionPreview({
      state: { ...baseState, contactId: "user-picked-uuid" },
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: { ...baseExtraction, vendorName: "Acme Inc" },
      builtItems: [],
    });

    expect(result.previewFields.size).toBe(0);
    expect(result.nextState.supplierName).toBe("");
  });

  it("previews currency only when currencyCode equals defaultCurrency", () => {
    const userPickedCurrency = acceptExtractionPreview({
      state: { ...baseState, currencyCode: "USD" },
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: { ...baseExtraction, currency: "GBP" },
      builtItems: [],
    });
    expect(userPickedCurrency.previewFields.has("currencyCode")).toBe(false);
    expect(userPickedCurrency.nextState.currencyCode).toBe("USD");

    const stillDefault = acceptExtractionPreview({
      state: baseState,
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: { ...baseExtraction, currency: "GBP" },
      builtItems: [],
    });
    expect(stillDefault.previewFields.has("currencyCode")).toBe(true);
    expect(stillDefault.nextState.currencyCode).toBe("GBP");
    expect(stillDefault.snapshot.currencyCode).toBe("EUR");
  });

  const accept = (
    state: Partial<CurrentFormState>,
    data: Partial<ExtractedData>,
    extra: {
      supplierMatch?: { contactId: string } | null;
      userSet?: { date?: boolean; currency?: boolean };
    } = {},
  ) =>
    acceptExtractionPreview({
      state: { ...baseState, ...state },
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: extra.supplierMatch ?? null,
      data: { ...baseExtraction, ...data },
      builtItems: [],
      userSet: extra.userSet,
    });

  it("keeps a typed supplier name and leaves the VAT empty", () => {
    const result = accept(
      { supplierName: "My Typed Shop" },
      { vendorName: "Receipt Shop", vendorVat: "EL123456789" },
    );
    expect(result.nextState.supplierName).toBe("My Typed Shop");
    expect(result.nextState.supplierVat).toBe("");
    expect(result.previewFields.has("supplierName")).toBe(false);
    expect(result.previewFields.has("supplierVat")).toBe(false);
  });

  it("leaves the name empty when only a VAT was typed", () => {
    const result = accept(
      { supplierVat: "EL999999999" },
      { vendorName: "Receipt Shop", vendorVat: "EL123456789" },
    );
    expect(result.nextState.supplierName).toBe("");
    expect(result.nextState.supplierVat).toBe("EL999999999");
  });

  it("skips the contact match when a name was typed", () => {
    const result = accept(
      { supplierName: "My Typed Shop" },
      { vendorName: "Receipt Shop" },
      { supplierMatch: { contactId: "saved-uuid" } },
    );
    expect(result.nextState.contactId).toBe("");
    expect(result.previewFields.has("contactId")).toBe(false);
  });

  it("fills name and VAT when the supplier is wholly empty", () => {
    const result = accept(
      {},
      { vendorName: "Receipt Shop", vendorVat: "EL123456789" },
    );
    expect(result.nextState.supplierName).toBe("Receipt Shop");
    expect(result.nextState.supplierVat).toBe("EL123456789");
  });

  it("keeps a date the user changed, fills an untouched one", () => {
    const touched = accept(
      { expenseDate: "2026-01-02" },
      { date: "2026-03-04" },
      { userSet: { date: true } },
    );
    expect(touched.nextState.expenseDate).toBe("2026-01-02");
    expect(touched.previewFields.has("expenseDate")).toBe(false);

    const untouched = accept({}, { date: "2026-03-04" });
    expect(untouched.nextState.expenseDate).toBe("2026-03-04");
  });

  it("keeps a currency the user changed back to the default", () => {
    const result = accept(
      {},
      { currency: "GBP" },
      { userSet: { currency: true } },
    );
    expect(result.nextState.currencyCode).toBe("EUR");
    expect(result.previewFields.has("currencyCode")).toBe(false);
  });

  it("fills a date the user cleared", () => {
    const result = accept(
      { expenseDate: "" },
      { date: "2026-03-04" },
      { userSet: { date: true } },
    );
    expect(result.nextState.expenseDate).toBe("2026-03-04");
  });

  it("previews line items when items[] is empty and builtItems is non-empty", () => {
    const built: LineItem[] = [
      {
        id: "item-1",
        productId: "",
        sortOrder: 0,
        name: "Coffee",
        description: "",
        quantity: "1",
        unitPrice: "3.00",
        unit: "",
        taxCategory: "standard",
        taxRate: "24.00",
        taxAmount: "0.72",
        lineTotal: "3.72",
      },
    ];
    const result = acceptExtractionPreview({
      state: baseState,
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: baseExtraction,
      builtItems: built,
    });

    expect(result.previewLineItems.has("item-1")).toBe(true);
    expect(result.nextState.items).toEqual(built);
  });

  it("does not preview line items when items[] is already non-empty", () => {
    const existingItem: LineItem = {
      id: "user-item",
      productId: "",
      sortOrder: 0,
      name: "User-typed",
      description: "",
      quantity: "1",
      unitPrice: "1.00",
      unit: "",
      taxCategory: "standard",
      taxRate: "24.00",
      taxAmount: "0.24",
      lineTotal: "1.24",
    };
    const result = acceptExtractionPreview({
      state: { ...baseState, items: [existingItem] },
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: baseExtraction,
      builtItems: [
        {
          ...existingItem,
          id: "ai-item",
          name: "AI-built",
        },
      ],
    });

    expect(result.previewLineItems.size).toBe(0);
    expect(result.nextState.items).toEqual([existingItem]);
  });
});

describe("discardPreview", () => {
  it("restores snapshotted fields and drops AI-built line items", () => {
    const stateAfterAccept: CurrentFormState = {
      contactId: "contact-1",
      supplierName: "",
      supplierVat: "",
      supplierInvoiceNumber: "",
      expenseDate: "2026-04-15",
      currencyCode: "GBP",
      description: "Coffee receipt",
      categoryId: "cat-coffee",
      usesInclusiveTax: false,
      items: [
        {
          id: "ai-1",
          productId: "",
          sortOrder: 0,
          name: "Coffee",
          description: "",
          quantity: "1",
          unitPrice: "3.00",
          unit: "",
          taxCategory: "standard",
          taxRate: "24.00",
          taxAmount: "0.72",
          lineTotal: "3.72",
        },
      ],
    };
    const previewFields = new Set<PreviewableFieldName>([
      "contactId",
      "expenseDate",
      "currencyCode",
      "description",
      "categoryId",
    ]);
    const previewLineItems = new Set<string>(["ai-1"]);
    const snapshot: Snapshot = {
      contactId: "",
      expenseDate: "2026-04-27",
      currencyCode: "EUR",
      description: "",
      categoryId: "",
    };

    const result = discardPreview({
      state: stateAfterAccept,
      previewFields,
      previewLineItems,
      snapshot,
    });

    expect(result.nextState.contactId).toBe("");
    expect(result.nextState.expenseDate).toBe("2026-04-27");
    expect(result.nextState.currencyCode).toBe("EUR");
    expect(result.nextState.description).toBe("");
    expect(result.nextState.categoryId).toBe("");
    expect(result.nextState.items).toEqual([]);
  });

  it("does not touch fields that were not in previewFields", () => {
    const state: CurrentFormState = {
      contactId: "user-typed",
      supplierName: "User Inc",
      supplierInvoiceNumber: "",
      supplierVat: "",
      expenseDate: "2026-04-27",
      currencyCode: "EUR",
      description: "user note",
      categoryId: "",
      items: [],
      usesInclusiveTax: false,
    };
    const previewFields = new Set<PreviewableFieldName>(["categoryId"]);
    const previewLineItems = new Set<string>();
    const snapshot: Snapshot = { categoryId: "snapshot-cat" };

    const result = discardPreview({
      state,
      previewFields,
      previewLineItems,
      snapshot,
    });

    expect(result.nextState.contactId).toBe("user-typed");
    expect(result.nextState.supplierName).toBe("User Inc");
    expect(result.nextState.description).toBe("user note");
    expect(result.nextState.categoryId).toBe("snapshot-cat");
  });
});

describe("exitFieldPreview", () => {
  it("removes the named field from previewFields and snapshot", () => {
    const previewFields = new Set<PreviewableFieldName>([
      "supplierName",
      "expenseDate",
    ]);
    const snapshot: Snapshot = {
      supplierName: "",
      expenseDate: "2026-04-27",
    };

    const result = exitFieldPreview({
      name: "supplierName",
      previewFields,
      snapshot,
    });

    expect(result.previewFields.has("supplierName")).toBe(false);
    expect(result.previewFields.has("expenseDate")).toBe(true);
    expect(result.snapshot.supplierName).toBeUndefined();
    expect(result.snapshot.expenseDate).toBe("2026-04-27");
  });

  it("is idempotent when name is already absent", () => {
    const previewFields = new Set<PreviewableFieldName>(["expenseDate"]);
    const snapshot: Snapshot = { expenseDate: "2026-04-27" };

    const result = exitFieldPreview({
      name: "supplierName",
      previewFields,
      snapshot,
    });

    expect(result.previewFields.has("expenseDate")).toBe(true);
    expect(result.snapshot.expenseDate).toBe("2026-04-27");
  });
});

describe("exitItemPreview", () => {
  it("removes the id from previewLineItems", () => {
    const previewLineItems = new Set<string>(["a", "b", "c"]);

    const result = exitItemPreview({
      id: "b",
      previewLineItems,
    });

    expect(result.previewLineItems.has("a")).toBe(true);
    expect(result.previewLineItems.has("b")).toBe(false);
    expect(result.previewLineItems.has("c")).toBe(true);
  });

  it("is idempotent when id is already absent", () => {
    const previewLineItems = new Set<string>(["a"]);

    const result = exitItemPreview({
      id: "missing",
      previewLineItems,
    });

    expect(result.previewLineItems.has("a")).toBe(true);
    expect(result.previewLineItems.size).toBe(1);
  });
});

describe("supplier name, VAT and contact stay one unit", () => {
  const applied = acceptExtractionPreview({
    state: baseState,
    defaultCurrency: "EUR",
    defaultTaxRate: "24.00",
    usesInclusiveTax: false,
    supplierMatch: null,
    data: { ...baseExtraction, vendorName: "Receipt Shop", vendorVat: "EL1" },
    builtItems: [],
  });

  it("typing a name drops the receipt's VAT from the preview", () => {
    const result = releaseSupplierPreview({
      state: { ...applied.nextState, supplierName: "Typed" },
      edited: "supplierName",
      previewFields: applied.previewFields,
      snapshot: applied.snapshot,
    });
    expect(result.nextState.supplierName).toBe("Typed");
    expect(result.nextState.supplierVat).toBe("");
    expect(result.previewFields.size).toBe(0);
  });
});

describe("removing the attachment", () => {
  const item = { id: "i1", name: "Coffee" } as unknown as LineItem;
  const read = (extra: Partial<ExtractedData> = {}, supplierMatch = null) => {
    const accepted = acceptExtractionPreview({
      state: baseState,
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch,
      data: {
        ...baseExtraction,
        vendorName: "Shop A",
        vendorVat: "EL1",
        description: "From receipt",
        ...extra,
      },
      builtItems: [item],
    });
    return {
      state: accepted.nextState,
      origin: recordReceiptOrigin(emptyReceiptOrigin(), accepted),
    };
  };

  it("clears everything the receipt filled and the user did not change", () => {
    const { state, origin } = read();
    expect(removeReceiptValues({ state, origin })).toEqual(baseState);
  });

  it("keeps a value the user edited, and a line the user edited", () => {
    const { state, origin } = read();
    const next = removeReceiptValues({
      state: {
        ...state,
        description: "Mine",
        items: [{ ...item, name: "Tea" }, { id: "own" } as LineItem],
      },
      origin,
    });
    expect(next.description).toBe("Mine");
    expect(next.supplierName).toBe("");
    expect(next.items.map((it) => it.id)).toEqual(["i1", "own"]);
  });

  it("keeps all three supplier fields when one of them was changed", () => {
    const { state, origin } = read();
    const next = removeReceiptValues({
      state: { ...state, supplierVat: "EL2" },
      origin,
    });
    expect(next.supplierName).toBe("Shop A");
    expect(next.supplierVat).toBe("EL2");
  });

  it("keeps a contact that was set after the read", () => {
    const { state, origin } = read();
    const next = removeReceiptValues({
      state: { ...state, contactId: "c1" },
      origin,
    });
    expect(next.contactId).toBe("c1");
    expect(next.supplierName).toBe("Shop A");
  });

  it("removes a line whose totals were only recalculated", () => {
    const { state, origin } = read();
    const next = removeReceiptValues({
      state: {
        ...state,
        items: [{ ...item, taxAmount: "1.00", lineTotal: "9.00" }],
      },
      origin,
    });
    expect(next.items).toEqual([]);
  });

  it("clears the contact the form switched to for the receipt's VAT", () => {
    const { state, origin } = read();
    const matched = recordVatMatch(origin, {
      before: {
        supplierName: state.supplierName,
        supplierVat: state.supplierVat,
      },
      match: { contactId: "c1", supplierName: "Saved Ltd", supplierVat: "EL1" },
    });
    const next = removeReceiptValues({
      state: {
        ...state,
        contactId: "c1",
        supplierName: "Saved Ltd",
        supplierVat: "EL1",
      },
      origin: matched,
    });
    expect(next.contactId).toBe("");
    expect(next.supplierName).toBe("");
  });
});

describe("the number printed on the receipt", () => {
  const accept = (state: CurrentFormState, documentNumber: string | null) =>
    acceptExtractionPreview({
      state,
      defaultCurrency: "EUR",
      defaultTaxRate: "24.00",
      usesInclusiveTax: false,
      supplierMatch: null,
      data: { ...baseExtraction, documentNumber },
      builtItems: [],
    });

  it("fills an empty number as a preview the user can discard", () => {
    const accepted = accept(baseState, "TPY12");
    expect(accepted.nextState.supplierInvoiceNumber).toBe("TPY12");
    expect(accepted.previewFields.has("supplierInvoiceNumber")).toBe(true);
    const discarded = discardPreview({
      state: accepted.nextState,
      previewFields: accepted.previewFields,
      previewLineItems: accepted.previewLineItems,
      snapshot: accepted.snapshot,
    });
    expect(discarded.nextState.supplierInvoiceNumber).toBe("");
  });

  it("never overwrites a number the user typed", () => {
    const typed = { ...baseState, supplierInvoiceNumber: "MINE-1" };
    const accepted = accept(typed, "TPY12");
    expect(accepted.nextState.supplierInvoiceNumber).toBe("MINE-1");
    expect(accepted.previewFields.has("supplierInvoiceNumber")).toBe(false);
  });

  it("leaves the number alone when the receipt has none", () => {
    const accepted = accept(baseState, null);
    expect(accepted.previewFields.has("supplierInvoiceNumber")).toBe(false);
  });

  it("is cleared with the attachment while it is still the receipt's", () => {
    const accepted = accept(baseState, "TPY12");
    const origin = recordReceiptOrigin(emptyReceiptOrigin(), accepted);
    expect(
      removeReceiptValues({ state: accepted.nextState, origin })
        .supplierInvoiceNumber,
    ).toBe("");
    expect(
      removeReceiptValues({
        state: { ...accepted.nextState, supplierInvoiceNumber: "TPY13" },
        origin,
      }).supplierInvoiceNumber,
    ).toBe("TPY13");
  });
});
