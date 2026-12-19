import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { negateAmount, type PreparedLineReplacement } from "@/lib/expenses";
import { bookedVatAgrees } from "./booked-vat";
import type { PreparedVatFill } from "./missing-vat";
import { SOURCE_RECORD_KIND } from "./types";

const toCents = (v: string) => Math.round(Number(v) * 100);

/**
 * Whether a tax office record may set an expense's amounts. Refuses records
 * needing a person to decide VAT, and a currency other than the expense's.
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
  return !currency || currency.toUpperCase() === expenseCurrency.toUpperCase();
}

/** What "Use myDATA values" leaves on the expense: the record's lines and signed amounts. */
export interface SourceOverwrite {
  /** Signed like the expense: a credit note is negative. */
  total: string;
  taxAmount: string;
  credit: boolean;
  /** The record's lines, positive; the writer negates them for a credit. */
  replacement: PreparedLineReplacement;
}

/** What the confirm dialog shows: the expense now, and the record's amounts as they will be written. */
export interface SourceChange {
  expenseTotal: string;
  expenseVat: string;
  recordTotal: string;
  recordVat: string;
}

/**
 * What "Use myDATA values" would leave on the expense, or null when it cannot
 * run; the card and the action both ask this. Requires a tax office purchase
 * in the expense's currency with no VAT a person must decide, lines summing to the record's amount in whole cents, a fitting sign
 * (credit note negative, invoice positive; a non-zero expense of the other
 * sign is refused), no other expense linked to the record, and the record's VAT
 * agreeing with the VAT of its lines.
 */
export function prepareSourceOverwrite(input: {
  doc: Pick<
    InboundDocument,
    | "source"
    | "kind"
    | "amount"
    | "currency"
    | "bookedVat"
    | "matchedExpenseId"
    | "reviewReason"
  >;
  /** The record is a purchase the user received (a transmitted one). */
  isPurchase: boolean;
  expense: { id: string; total: string; currencyCode: string } | null;
  /** What a fill of the record would write. */
  fill: PreparedVatFill | null;
}): SourceOverwrite | null {
  const { doc, expense, fill } = input;
  if (
    !expense ||
    !fill ||
    !doc.amount ||
    !canOverwriteFromSource({
      fromTaxOffice:
        doc.source === INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED ||
        input.isPurchase,
      amount: doc.amount,
      currency: doc.currency,
      needsPerson: doc.reviewReason !== null,
      expenseCurrency: expense.currencyCode,
    })
  ) {
    return null;
  }
  if (doc.matchedExpenseId && doc.matchedExpenseId !== expense.id) return null;
  const { replacement } = fill;
  if (toCents(replacement.total) !== Math.abs(toCents(doc.amount))) return null;
  const credit = doc.kind === SOURCE_RECORD_KIND.CREDIT_NOTE;
  const current = toCents(expense.total);
  if (current !== 0 && current < 0 !== credit) return null;
  if (!bookedVatAgrees(doc, { taxAmount: replacement.taxAmount })) return null;
  const sign = (amount: string) => (credit ? negateAmount(amount) : amount);
  return {
    total: sign(replacement.total),
    taxAmount: sign(replacement.taxAmount),
    credit,
    replacement,
  };
}
