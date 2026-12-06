import { fromCents, toCents, ZERO } from "./money-cents";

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
  subtotal: string;
  taxAmount: string;
  /** Net plus VAT: what revenue and VAT reports use. */
  total: string;
  /** The withheld part. The client pays it to the tax office, so it is never owed to the user. */
  amountPaid: string;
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

/** Totals of an issued document imported as an external invoice. */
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
    total +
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
