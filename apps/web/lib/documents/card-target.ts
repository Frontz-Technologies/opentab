export type CardTarget = {
  expenseId: string | null;
  invoiceId: string | null;
  creditNoteId: string | null;
};

export type KnownDocuments = {
  expense: (id: string) => boolean;
  invoice: (id: string) => boolean;
  creditNote: (id: string) => boolean;
};

/**
 * Single source of card targets for the page and resolveFlag. A flag's own
 * targets count only inside the organisation (a broken id gives none); a flag
 * with none of its own takes what its source row now matches.
 */
export function cardTarget(
  own: CardTarget,
  matched: CardTarget,
  known: KnownDocuments,
): CardTarget {
  const keep = (id: string | null, has: (id: string) => boolean) =>
    id && has(id) ? id : null;
  const mine = {
    expenseId: keep(own.expenseId, known.expense),
    invoiceId: keep(own.invoiceId, known.invoice),
    creditNoteId: keep(own.creditNoteId, known.creditNote),
  };
  if (mine.expenseId || mine.invoiceId || mine.creditNoteId) return mine;
  if (own.expenseId || own.invoiceId || own.creditNoteId) return mine;
  return {
    expenseId: keep(matched.expenseId, known.expense),
    invoiceId: keep(matched.invoiceId, known.invoice),
    creditNoteId: keep(matched.creditNoteId, known.creditNote),
  };
}

export const matchedTargetOf = (
  doc:
    | {
        matchedExpenseId: string | null;
        matchedInvoiceId: string | null;
        matchedCreditNoteId: string | null;
        /** A sale in `document` (the card carries its id as invoice or credit note), set when `saleKind` is. */
        documentId?: string | null;
        saleKind?: "invoice" | "credit_note" | null;
      }
    | undefined,
): CardTarget => ({
  expenseId: doc?.matchedExpenseId ?? null,
  invoiceId:
    doc?.matchedInvoiceId ??
    (doc?.saleKind === "invoice" ? (doc.documentId ?? null) : null),
  creditNoteId:
    doc?.matchedCreditNoteId ??
    (doc?.saleKind === "credit_note" ? (doc.documentId ?? null) : null),
});
