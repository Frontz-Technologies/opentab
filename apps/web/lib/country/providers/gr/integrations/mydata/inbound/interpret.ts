// Reads a purchase record once, by its document rule, when it arrives: what
// the document cost, the VAT the buyer accounts for on its own, and whether a
// person must look at it. The stored columns on the source row come from here,
// so matching and expense creation never work the amounts out again.

import { purchaseVatRule } from "./document-policy";
import { fromCents, ONE, toCents, ZERO } from "./money-cents";
import type { ParsedInvoice } from "./types";
import { checkLineTotals } from "./vat-groups";

/** Why a purchase is left to a person. Short codes: they are stored on the row. */
export const REVIEW_REASON = {
  /** VAT on lines, and no line marked as the buyer's own calculation. */
  SUPPLIER_VAT_CHARGED: "supplier_vat_charged",
  /** The base of the calculation lines is not the base of the other lines. */
  BASE_DIFFERS: "base_differs",
  /** The lines do not add up to the summary net and VAT. */
  TOTALS_DIFFER: "totals_differ",
  /** The summary gross is not net plus VAT. */
  GROSS_DIFFERS: "gross_differs",
  /** Fees, stamp duty, other taxes, deductions or withholding are present. */
  EXTRA_CHARGES: "extra_charges",
} as const;

export type ReviewReason = (typeof REVIEW_REASON)[keyof typeof REVIEW_REASON];

/**
 * What a purchase does with its VAT: `book` it as input VAT, move it into the
 * cost (`to_cost`, tax 0), or leave the record to a person (`review`).
 */
export type PurchaseTreatment = "book" | "to_cost" | "review";

type Line = ParsedInvoice["invoiceDetails"][number];

export interface PurchaseReading {
  /**
   * What the document cost, unsigned, in the document currency. For a review
   * record it is the source total (gross plus withheld), for display only.
   */
  comparableAmount: string;
  /** `totalGrossValue` as printed. */
  sourceGross: string;
  /** VAT the buyer accounts for on a reverse-charge purchase, apart from supplier VAT. */
  selfAssessedVat: string | null;
  treatment: PurchaseTreatment;
  reviewReason: ReviewReason | null;
  /** The lines the expense is built from. */
  expenseLines: Line[];
}

/**
 * "Other expense-related information": the classification category that the
 * lines of a reverse-charge purchase carry for the VAT the buyer calculates.
 */
const CALCULATION_CATEGORY = "category2_95";

const abs = (v: bigint) => (v < ZERO ? -v : v);

const sumOf = (lines: readonly Line[], pick: (l: Line) => string) =>
  lines.reduce((s, l) => s + toCents(pick(l)), ZERO);

/**
 * A line with VAT where every classification that names a category is the
 * calculation category (at least one). Classifications without a category
 * (the VAT_3xx kind) are ignored.
 */
function isCalculationLine(line: Line): boolean {
  if (toCents(line.vatAmount) <= ZERO) return false;
  const categories = line.expensesClassification
    .map((c) => c.classificationCategory)
    .filter((c): c is string => c !== undefined);
  return (
    categories.length > 0 && categories.every((c) => c === CALCULATION_CATEGORY)
  );
}

function hasExtraCharges(invoice: ParsedInvoice): boolean {
  const s = invoice.invoiceSummary;
  const summary = [
    s.totalWithheldAmount,
    s.totalFeesAmount,
    s.totalStampDutyAmount,
    s.totalOtherTaxesAmount,
    s.totalDeductionsAmount,
  ];
  const perLine = invoice.invoiceDetails.flatMap((l) => [
    l.withheldAmount,
    l.stampDutyAmount,
    l.feesAmount,
    l.otherTaxesAmount,
    l.deductionsAmount,
  ]);
  return [...summary, ...perLine].some(
    (v) => v !== undefined && toCents(v) > ZERO,
  );
}

/** The reverse-charge rule (14.1 to 14.4, 14.31): sums are compared in cents, so several rates work. */
function readReverseCharge(
  invoice: ParsedInvoice,
  asPrinted: PurchaseReading,
): PurchaseReading {
  const lines = invoice.invoiceDetails;
  const s = invoice.invoiceSummary;
  const review = (reason: ReviewReason): PurchaseReading => ({
    ...asPrinted,
    treatment: "review",
    reviewReason: reason,
  });

  if (!lines.some((l) => toCents(l.vatAmount) > ZERO)) {
    // VAT only in the summary: the lines do not support it.
    return toCents(s.totalVatAmount) > ZERO
      ? review(REVIEW_REASON.TOTALS_DIFFER)
      : { ...asPrinted, treatment: "to_cost" };
  }

  const calculation = lines.filter(isCalculationLine);
  if (calculation.length === 0) {
    return review(REVIEW_REASON.SUPPLIER_VAT_CHARGED);
  }
  const others = lines.filter((l) => !calculation.includes(l));

  if (!checkLineTotals(lines, s).ok) return review(REVIEW_REASON.TOTALS_DIFFER);
  if (hasExtraCharges(invoice)) return review(REVIEW_REASON.EXTRA_CHARGES);
  const base = (l: Line) => l.netValue;
  if (abs(sumOf(calculation, base) - sumOf(others, base)) > ONE) {
    return review(REVIEW_REASON.BASE_DIFFERS);
  }
  const gross = toCents(s.totalNetValue) + toCents(s.totalVatAmount);
  if (abs(toCents(s.totalGrossValue) - gross) > ONE) {
    return review(REVIEW_REASON.GROSS_DIFFERS);
  }

  // The other lines are the cost; their own VAT, if any, is part of it.
  return {
    ...asPrinted,
    comparableAmount: fromCents(
      sumOf(others, base) + sumOf(others, (l) => l.vatAmount),
    ),
    selfAssessedVat: fromCents(sumOf(calculation, (l) => l.vatAmount)),
    treatment: "to_cost",
    expenseLines: others,
  };
}

/**
 * Reads one purchase (a transmitted record the business made as buyer) by the
 * rule of its invoice type. Throws when an amount is not a plain decimal; a
 * parsed invoice never has one.
 */
export function interpretPurchase(invoice: ParsedInvoice): PurchaseReading {
  const s = invoice.invoiceSummary;
  const asPrinted: PurchaseReading = {
    comparableAmount: fromCents(
      toCents(s.totalGrossValue) + toCents(s.totalWithheldAmount),
    ),
    sourceGross: s.totalGrossValue,
    selfAssessedVat: null,
    treatment: "book",
    reviewReason: null,
    expenseLines: invoice.invoiceDetails,
  };
  const rule = purchaseVatRule(invoice.invoiceHeader.invoiceType);
  if (rule === "reverse_charge") return readReverseCharge(invoice, asPrinted);
  if (rule === "issuer_country" && invoice.issuer?.country !== "GR") {
    return { ...asPrinted, treatment: "to_cost" };
  }
  return asPrinted;
}
