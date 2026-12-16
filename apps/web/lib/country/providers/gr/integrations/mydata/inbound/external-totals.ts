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
   * deductions. The spec does not state the formula, so this is information
   * only and never a reason to reject a document.
   */
  grossMatchesFormula: boolean;
}

/**
 * Totals of an issued document imported as an external invoice: net, VAT and
 * their sum, as the plan for the sync says. Fees, stamp duty, other taxes and
 * deductions are not modelled; they go to the notes (`extras`). The withheld
 * part counts as paid: the client pays it to the tax office, never to the
 * issuer.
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
   * True when the expense total cannot follow the document: deductions bigger
   * than the fees, or a gross value the amounts do not add up to (more than a
   * cent off). The caller opens an amount-mismatch flag so a person checks it.
   * Withholding alone never sets it.
   */
  mismatch: boolean;
}

/**
 * What a received document charges beyond net and VAT. The expense total is
 * net + VAT + fees + stamp duty + other taxes - deductions, which is the gross
 * value plus the withheld part: withholding is paid to the tax office by the
 * payer and never lowers what the expense cost. The extra item is added only
 * when it is positive and the whole formula reproduces the gross value within
 * a cent; otherwise nothing is guessed and the amounts go to the notes.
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
