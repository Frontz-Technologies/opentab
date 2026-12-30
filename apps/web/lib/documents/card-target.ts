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
 * What a source row is linked to: its expense, or its `document` in the slot of
 * the document's kind.
 */
export function matchedTargetOf(
  doc:
    { matchedExpenseId: string | null; documentId: string | null } | undefined,
  kind?: string,
): CardTarget {
  const linked = kind ? (doc?.documentId ?? null) : null;
  const isSale = kind === "invoice" || kind === "credit_note";
  return {
    expenseId: (isSale ? null : linked) ?? doc?.matchedExpenseId ?? null,
    invoiceId: kind === "invoice" ? linked : null,
    creditNoteId: kind === "credit_note" ? linked : null,
  };
}
