/** The kind of sale screen: a plain invoice or a credit note. */
export type SaleKind = "invoice" | "credit_note";

/** Per kind: the page path, the API base, the translation key and the filter chips. */
export const SALE_SCREENS = {
  invoice: {
    path: "/invoices",
    api: "/api/invoices",
    texts: "invoices",
    chips: ["all", "draft", "open", "paid", "overdue"],
  },
  credit_note: {
    path: "/credit-notes",
    api: "/api/credit-notes",
    texts: "creditNotes",
    chips: ["all", "draft", "issued", "void"],
  },
} as const satisfies Record<SaleKind, Record<string, unknown>>;

/** Map a string kind to a SaleKind: "credit_note" stays, anything else is "invoice". */
export function saleKindOf(kind: string): SaleKind {
  return kind === "credit_note" ? "credit_note" : "invoice";
}
