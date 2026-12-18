export type CardTarget = {
  expenseId: string | null;
  invoiceId: string | null;
  creditNoteId: string | null;
};

/** Which documents exist in the organisation; the page and the server each supply their own lookup. */
export type KnownDocuments = {
  expense: (id: string) => boolean;
  invoice: (id: string) => boolean;
  creditNote: (id: string) => boolean;
};

/**
 * The one rule for what a card is about, used by the page (to pick buttons)
 * and by `resolveFlag` (to allow them), so they never disagree. The flag's own
 * targets, each kept only when the document is in the organisation; a flag
 * that names a target that is not (a broken id) has none; a flag with no
 * target of its own takes what its source row is matched to now.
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

/** The target ids a source row is matched to. */
export const matchedTargetOf = (
  doc:
    | {
        matchedExpenseId: string | null;
        matchedInvoiceId: string | null;
        matchedCreditNoteId: string | null;
      }
    | undefined,
): CardTarget => ({
  expenseId: doc?.matchedExpenseId ?? null,
  invoiceId: doc?.matchedInvoiceId ?? null,
  creditNoteId: doc?.matchedCreditNoteId ?? null,
});
