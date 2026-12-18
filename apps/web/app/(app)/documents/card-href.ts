/** Where the title of a card links: the expense, else the invoice, else the credit note. */
export function cardHref(row: {
  expenseId: string | null;
  invoiceId: string | null;
  creditNoteId: string | null;
}): string | null {
  if (row.expenseId) return `/expenses/${row.expenseId}`;
  if (row.invoiceId) return `/invoices/${row.invoiceId}`;
  if (row.creditNoteId) return `/credit-notes/${row.creditNoteId}`;
  return null;
}
