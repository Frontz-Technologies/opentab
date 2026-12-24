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

/**
 * What a source row is matched to. A row linked to a `document` has only
 * `documentId`; `kindOf` says which slot it fills (sale kinds by their own,
 * every purchase kind as an expense).
 */
export const matchedTargetOf = (
  doc:
    | {
        matchedExpenseId: string | null;
        matchedInvoiceId: string | null;
        matchedCreditNoteId: string | null;
        documentId?: string | null;
      }
    | undefined,
  kindOf?: (documentId: string) => string | undefined,
): CardTarget => {
  const kind = doc?.documentId ? kindOf?.(doc.documentId) : undefined;
  const linked = doc?.documentId ?? null;
  return {
    expenseId:
      doc?.matchedExpenseId ??
      (kind === "bill" || kind === "supplier_credit" ? linked : null),
    invoiceId: doc?.matchedInvoiceId ?? (kind === "invoice" ? linked : null),
    creditNoteId:
      doc?.matchedCreditNoteId ?? (kind === "credit_note" ? linked : null),
  };
};
