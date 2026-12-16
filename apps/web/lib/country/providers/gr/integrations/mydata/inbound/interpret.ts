// Reads one myDATA record once, by its document rule: what the document cost,
// the VAT the buyer accounts for on its own, and whether a person must look at
// it. `readAmounts` fills the stored amount columns of the source row from
// here, and the gates (match, link, draft, "Use myDATA values", the missing-VAT
// fill and the cards) read those columns. Only the expense builder still calls
// `interpretPurchase` on the payload, for the lines of a purchase.

import { SOURCE_REVIEW_REASON, type SourceReviewReason } from "@/lib/documents";
import { purchaseVatRule } from "./document-policy";
import { fromCents, ONE, toCents, ZERO } from "./money-cents";
import type { ParsedInvoice } from "./types";
import { checkLineTotals } from "./vat-groups";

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
  /** Printed gross, stored to two decimal places. */
  sourceGross: string;
  /** VAT the buyer accounts for on a reverse-charge purchase, apart from supplier VAT. */
  selfAssessedVat: string | null;
  /**
   * The VAT the expense books as input VAT: the summary VAT when booked,
   * "0.00" when moved into the cost, null for a record left to a person.
   */
  bookedVat: string | null;
  treatment: PurchaseTreatment;
  reviewReason: SourceReviewReason | null;
  /** The lines the expense is built from. */
  expenseLines: Line[];
}

/**
 * "Other expense-related information": the classification category that the
 * lines of a reverse-charge purchase carry for the VAT the buyer calculates.
 */
const CALCULATION_CATEGORY = "category2_95";

/** What a document cost as printed: the gross plus the withheld part, which is paid to the tax office and does not lower the cost. */
const printedAmount = (s: ParsedInvoice["invoiceSummary"]) =>
  fromCents(toCents(s.totalGrossValue) + toCents(s.totalWithheldAmount));

/** The stored two-decimal format: a printed "124.5" is stored as "124.50". */
const padded = (amount: string) => fromCents(toCents(amount));

const NO_VAT = "0.00";

const abs = (v: bigint) => (v < ZERO ? -v : v);

const sumOf = (lines: readonly Line[], pick: (l: Line) => string) =>
  lines.reduce((s, l) => s + toCents(pick(l)), ZERO);

/**
 * A line the buyer's own VAT calculation is booked on: every classification
 * that names a category is the calculation category (at least one), whatever
 * its VAT. Such a line is information, never cost. Classifications without a
 * category (the VAT_3xx kind) are ignored.
 */
function isCalculationLine(line: Line): boolean {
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
  const taxTotals = (invoice.taxesTotals ?? []).map((t) => t.taxAmount);
  return [...summary, ...perLine, ...taxTotals].some(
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
  const review = (reason: SourceReviewReason): PurchaseReading => ({
    ...asPrinted,
    bookedVat: null,
    treatment: "review",
    reviewReason: reason,
  });

  const calculation = lines.filter(isCalculationLine);
  const others = lines.filter((l) => !calculation.includes(l));

  if (calculation.length === 0) {
    if (lines.some((l) => toCents(l.vatAmount) > ZERO)) {
      return review(SOURCE_REVIEW_REASON.SUPPLIER_VAT_CHARGED);
    }
    // VAT only in the summary: the lines do not support it.
    return toCents(s.totalVatAmount) > ZERO
      ? review(SOURCE_REVIEW_REASON.TOTALS_DIFFER)
      : { ...asPrinted, bookedVat: NO_VAT, treatment: "to_cost" };
  }

  if (!checkLineTotals(lines, s).ok) {
    return review(SOURCE_REVIEW_REASON.TOTALS_DIFFER);
  }
  if (hasExtraCharges(invoice)) {
    return review(SOURCE_REVIEW_REASON.EXTRA_CHARGES);
  }
  const base = (l: Line) => l.netValue;
  if (
    others.length === 0 ||
    abs(sumOf(calculation, base) - sumOf(others, base)) > ONE
  ) {
    return review(SOURCE_REVIEW_REASON.BASE_DIFFERS);
  }
  const gross = toCents(s.totalNetValue) + toCents(s.totalVatAmount);
  if (abs(toCents(s.totalGrossValue) - gross) > ONE) {
    return review(SOURCE_REVIEW_REASON.GROSS_DIFFERS);
  }

  // The other lines are the cost; their own VAT, if any, is part of it.
  const selfAssessed = sumOf(calculation, (l) => l.vatAmount);
  return {
    ...asPrinted,
    comparableAmount: fromCents(
      sumOf(others, base) + sumOf(others, (l) => l.vatAmount),
    ),
    selfAssessedVat: selfAssessed > ZERO ? fromCents(selfAssessed) : null,
    bookedVat: NO_VAT,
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
    comparableAmount: printedAmount(s),
    sourceGross: padded(s.totalGrossValue),
    selfAssessedVat: null,
    bookedVat: padded(s.totalVatAmount),
    treatment: "book",
    reviewReason: null,
    expenseLines: invoice.invoiceDetails,
  };
  const rule = purchaseVatRule(invoice.invoiceHeader.invoiceType);
  if (rule === "reverse_charge") return readReverseCharge(invoice, asPrinted);
  if (rule === "issuer_country" && invoice.issuer?.country !== "GR") {
    return { ...asPrinted, bookedVat: NO_VAT, treatment: "to_cost" };
  }
  return asPrinted;
}

export type MydataDirection = "received" | "transmitted";

/**
 * True for a transmitted record the business made as buyer (13.x, 14.1-14.4,
 * 14.30, 16.1 and the credit types): its issuer is the supplier.
 */
export function isPurchase(
  invoice: ParsedInvoice,
  direction: MydataDirection,
): boolean {
  return (
    direction === "transmitted" &&
    purchaseVatRule(invoice.invoiceHeader.invoiceType) !== null
  );
}

/**
 * The amount columns of a source row, for every direction: a purchase is
 * read by its document rule, any other document as printed. `bookedVat` is the
 * VAT the source says the document books: the summary VAT for a received
 * document or a sale, the reading's value for a purchase.
 */
export function readAmounts(
  invoice: ParsedInvoice,
  direction: MydataDirection,
): {
  amount: string;
  sourceGrossAmount: string;
  selfAssessedVat: string | null;
  bookedVat: string | null;
  reviewReason: SourceReviewReason | null;
} {
  if (isPurchase(invoice, direction)) {
    const reading = interpretPurchase(invoice);
    return {
      amount: reading.comparableAmount,
      sourceGrossAmount: reading.sourceGross,
      selfAssessedVat: reading.selfAssessedVat,
      bookedVat: reading.bookedVat,
      reviewReason: reading.reviewReason,
    };
  }
  const s = invoice.invoiceSummary;
  return {
    amount: printedAmount(s),
    sourceGrossAmount: padded(s.totalGrossValue),
    selfAssessedVat: null,
    bookedVat: padded(s.totalVatAmount),
    reviewReason: null,
  };
}
