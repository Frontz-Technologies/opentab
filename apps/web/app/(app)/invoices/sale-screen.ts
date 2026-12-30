/** The kind of sale screen: a plain invoice, a credit note or a quote. */
export type SaleKind = "invoice" | "credit_note" | "quote";

/** The kinds that are issued documents: a quote never is. */
export type IssuedSaleKind = Exclude<SaleKind, "quote">;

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
  quote: {
    // No such route; a quote has no file, the view builds no link from it.
    path: "/quotes",
    api: "/api/quotes",
    texts: "quotes",
    chips: ["all", "draft", "sent", "accepted", "rejected", "converted"],
  },
} as const satisfies Record<SaleKind, Record<string, unknown>>;

/** Map a string kind to a SaleKind: "credit_note" and "quote" stay, anything else is "invoice". */
export function saleKindOf(kind: string): SaleKind {
  if (kind === "credit_note" || kind === "quote") return kind;
  return "invoice";
}
