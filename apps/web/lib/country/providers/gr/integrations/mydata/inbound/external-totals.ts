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

export interface ExternalTotals {
  /** The document's net value. */
  subtotal: string;
  taxAmount: string;
  /** Net plus VAT. Fees, stamp duty and other taxes are not modelled. */
  total: string;
  /** The withheld part. The client pays it to the tax office, so it is never owed to the user. */
  amountPaid: string;
  /** Total less the paid part, never below zero. */
  balance: string;
  /** Amounts OpenTab does not model, kept for the notes. Non-zero only. */
  extras: Partial<
    Record<"fees" | "stampDuty" | "otherTaxes" | "deductions", string>
  >;
  /**
   * Whether gross = net + VAT + fees + stamp duty + other taxes - withheld -
   * deductions. The spec gives no formula: informational only, never a reason
   * to reject a document.
   */
  grossMatchesFormula: boolean;
}

/**
 * Issued document imported as an external invoice: net, VAT and their sum.
 * Fees, stamp duty, other taxes and deductions go to the notes (extras).
 * Withheld counts as paid: the client pays the tax office, not the issuer.
 */
export function computeExternalTotals(s: SummaryAmounts): ExternalTotals {
  const net = toCents(s.totalNetValue);
  const vat = toCents(s.totalVatAmount);
  const withheld = toCents(s.totalWithheldAmount);
  const total = net + vat;
  const paid = withheld > total ? total : withheld;

  const extras: ExternalTotals["extras"] = {};
  const add = (key: keyof ExternalTotals["extras"], value: string) => {
    if (toCents(value) > ZERO) extras[key] = value;
  };
  add("fees", s.totalFeesAmount);
  add("stampDuty", s.totalStampDutyAmount);
  add("otherTaxes", s.totalOtherTaxesAmount);
  add("deductions", s.totalDeductionsAmount);

  const formula =
    net +
    vat +
    toCents(s.totalFeesAmount) +
    toCents(s.totalStampDutyAmount) +
    toCents(s.totalOtherTaxesAmount) -
    withheld -
    toCents(s.totalDeductionsAmount);

  return {
    subtotal: fromCents(net),
    taxAmount: fromCents(vat),
    total: fromCents(total),
    amountPaid: fromCents(paid),
    balance: fromCents(total - paid),
    extras,
    grossMatchesFormula: formula === toCents(s.totalGrossValue),
  };
}

/** The amounts left out of the total, as one line for the notes. */
export function externalExtrasNote(
  extras: ExternalTotals["extras"],
  withheld: string,
): string {
  const labels = {
    fees: "fees",
    stampDuty: "stamp duty",
    otherTaxes: "other taxes",
    deductions: "deductions",
  } as const;
  const parts = (Object.keys(labels) as (keyof typeof labels)[])
    .filter((k) => extras[k])
    .map((k) => `${labels[k]} ${extras[k]}`);
  if (toCents(withheld) > ZERO) parts.push(`withheld ${withheld}`);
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
  /** Amounts left out of the expense, for its notes. Empty when none. */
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
  add("withheld", withheld);
  return {
    itemAmount: addItem ? fromCents(extra) : null,
    note:
      parts.length > 0
        ? `myDATA amounts not in the total: ${parts.join(", ")}`
        : "",
    mismatch: extra < ZERO || !consistent,
  };
}
