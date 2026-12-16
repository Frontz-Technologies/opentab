/**
 * The one rule for "Use myDATA values". The server action
 * (`overwriteWithSourceTotal`) and the to-do card both read it, so the card
 * never offers a button the server would refuse.
 */
export function canOverwriteFromSource(input: {
  /** The record comes from the tax office: a received record, or a transmitted purchase. */
  fromTaxOffice: boolean;
  amount: string | null;
  /** Currency of the source record, null when it states none. */
  currency: string | null;
  needsPerson: boolean;
  /** Currency of the expense the flag points at; null when the flag has no expense. */
  expenseCurrency: string | null;
}): boolean {
  const { fromTaxOffice, amount, currency, needsPerson, expenseCurrency } =
    input;
  if (!fromTaxOffice || !amount || needsPerson || !expenseCurrency) {
    return false;
  }
  // No conversion is attempted: the same strict compare as `applySourceTotal`.
  return !currency || currency === expenseCurrency;
}
