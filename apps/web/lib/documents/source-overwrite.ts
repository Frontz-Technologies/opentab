import type { PreparedVatFill } from "./missing-vat";

const toCents = (v: string) => Math.round(Number(v) * 100);
const fromCents = (c: number) => (c / 100).toFixed(2);

/**
 * The gate of "Use myDATA values". `prepareSourceOverwrite` says what the
 * overwrite would leave on the expense; the server action writes exactly that,
 * and the to-do card offers the button only when it exists and the record's VAT
 * agrees. An edit of the expense after the card was drawn can still make it
 * impossible, so the server checks again under the lock.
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

/**
 * What scaling an expense to the record's amount leaves. Null for a zero-total
 * expense, or when the sign would flip. A supplier credit note is stored
 * negative; the record's amount is not.
 */
export function scaledTotals(
  expense: { total: string; subtotal: string },
  amount: string,
): {
  total: string;
  subtotal: string;
  taxAmount: string;
  factor: number;
} | null {
  if (Number(expense.total) === 0) return null;
  const signed =
    Number(expense.total) < 0 ? `-${amount.replace(/^-/, "")}` : amount;
  const factor = Number(signed) / Number(expense.total);
  if (factor < 0) return null;
  const newTotal = toCents(signed);
  const newSubtotal = Math.round(toCents(expense.subtotal) * factor);
  return {
    total: signed,
    subtotal: fromCents(newSubtotal),
    taxAmount: fromCents(newTotal - newSubtotal),
    factor,
  };
}

/** The total and VAT the expense holds after the overwrite. */
export interface SourceOverwrite {
  total: string;
  taxAmount: string;
  /** The fill that replaces the lines after the scaling, when it applies. */
  fill: PreparedVatFill | null;
}

/**
 * What "Use myDATA values" would leave on the expense, or null when it cannot
 * run. The scaled share is kept unless the record's own lines can fill the
 * expense and land on the same total.
 */
export function prepareSourceOverwrite(input: {
  fromTaxOffice: boolean;
  amount: string | null;
  currency: string | null;
  needsPerson: boolean;
  expense: { total: string; subtotal: string; currencyCode: string } | null;
  /** What a fill of the record would write; pass it only when the expense may take one. */
  fill: PreparedVatFill | null;
}): SourceOverwrite | null {
  const { expense, fill, amount } = input;
  if (
    !expense ||
    !amount ||
    !canOverwriteFromSource({
      ...input,
      expenseCurrency: expense.currencyCode,
    })
  ) {
    return null;
  }
  const scaled = scaledTotals(expense, amount);
  if (!scaled) return null;
  if (fill && toCents(fill.total) === toCents(scaled.total)) {
    return { total: scaled.total, taxAmount: fill.taxAmount, fill };
  }
  return { total: scaled.total, taxAmount: scaled.taxAmount, fill: null };
}
