import { fromCents, ONE, toCents, ZERO } from "./money-cents";

/** The summary fields of a parsed invoice that the totals read. */
export interface SummaryAmounts {
  totalNetValue: string;
  totalVatAmount: string;
  totalWithheldAmount: string;
  totalFeesAmount: string;
  totalStampDutyAmount: string;
  totalOtherTaxesAmount: string;
  totalDeductionsAmount: string;
  totalGrossValue: string;
}

/**
 * What an issued document charges or withholds beyond net and VAT, as one line
 * for its notes. OpenTab does not model these in the total. Empty when none.
 */
export function externalExtrasNote(s: SummaryAmounts): string {
  const parts = (
    [
      ["fees", s.totalFeesAmount],
      ["stamp duty", s.totalStampDutyAmount],
      ["other taxes", s.totalOtherTaxesAmount],
      ["deductions", s.totalDeductionsAmount],
      ["withheld", s.totalWithheldAmount],
    ] as const
  )
    .filter(([, value]) => toCents(value) > ZERO)
    .map(([label, value]) => `${label} ${value}`);
  return parts.length > 0
    ? `myDATA amounts not in the total: ${parts.join(", ")}`
    : "";
}

export interface ReceivedExtras {
  /**
   * Amount for one extra 0% VAT item that brings the expense to what the
   * supplier charged, or null when there is nothing to add.
   */
  itemAmount: string | null;
  /** Amounts left out of the bill, for its notes. Empty when none. */
  note: string;
  /**
   * True when deductions exceed fees, or amounts miss gross by over a cent. The
   * caller opens an amount-mismatch flag for a person to check. Withholding
   * alone never sets it.
   */
  mismatch: boolean;
}

/**
 * What a received document charges beyond net and VAT. Expense total = net +
 * VAT + fees + stamp duty + other taxes - deductions. Withheld is paid to the
 * tax office and never lowers the expense cost. Extras appear only when
 * positive and the formula matches gross to a cent; otherwise nothing is guessed
 * and the amounts go to the notes.
 */
export function receivedExpenseExtras(s: SummaryAmounts): ReceivedExtras {
  const fees = toCents(s.totalFeesAmount);
  const stamp = toCents(s.totalStampDutyAmount);
  const other = toCents(s.totalOtherTaxesAmount);
  const deductions = toCents(s.totalDeductionsAmount);
  const withheld = toCents(s.totalWithheldAmount);

  const extra = fees + stamp + other - deductions;
  const formula =
    toCents(s.totalNetValue) + toCents(s.totalVatAmount) + extra - withheld;
  const diff = formula - toCents(s.totalGrossValue);
  const consistent = diff >= -ONE && diff <= ONE;
  const addItem = extra > ZERO && consistent;

  const parts: string[] = [];
  const add = (label: string, cents: bigint) => {
    if (cents > ZERO) parts.push(`${label} ${fromCents(cents)}`);
  };
  if (!addItem) {
    add("fees", fees);
    add("stamp duty", stamp);
    add("other taxes", other);
    add("deductions", deductions);
  }
  return {
    itemAmount: addItem ? fromCents(extra) : null,
    note:
      parts.length > 0
        ? `myDATA amounts not in the total: ${parts.join(", ")}`
        : "",
    mismatch: extra < ZERO || !consistent,
  };
}
