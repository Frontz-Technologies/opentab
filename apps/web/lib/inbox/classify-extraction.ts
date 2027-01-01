import type { ExtractedExpenseData } from "@/lib/expenses";
import { MOST_AMOUNT } from "@/lib/books/client";
import { toAmount } from "@/lib/validation";
import { proofQuoteOf } from "./paid-proof";
import { PLAIN_AMOUNT, SOURCE_RECORD_KIND } from "./types";

/** What a stored file turned out to be, from the model's reading of it. */
export interface ReadRecord {
  kind: (typeof SOURCE_RECORD_KIND)[keyof typeof SOURCE_RECORD_KIND];
  amount: string;
  currency: string | null;
  issueDate: string;
  documentNumber: string | null;
  counterpartyName: string | null;
  counterpartyTaxId: string | null;
}

export type Classification =
  | { kind: "not_invoice" }
  | { kind: "incomplete" }
  | { kind: "complete"; record: ReadRecord };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
// Control characters (NUL included) break the database and log lines.
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Trimmed text, null when empty, undefined when unusable (control, too long). */
function clean(v: string | null, max: number): string | null | undefined {
  const t = v?.trim() ?? "";
  if (t === "") return null;
  if (t.length > max || CONTROL.test(t) || !t.isWellFormed()) return undefined;
  return t;
}

/** A real calendar day from 10 years back to 30 days ahead. */
function plausibleDate(v: string | null, now: Date): string | null {
  const day = v?.trim() ?? "";
  if (!DATE.test(day)) return null;
  const at = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) {
    return null;
  }
  const from = new Date(now);
  from.setUTCFullYear(from.getUTCFullYear() - 10);
  return at >= from && at.getTime() <= now.getTime() + 30 * DAY_MS ? day : null;
}

/** A total the books can hold; above it counts as not read. */
const usableTotal = (amount: string) =>
  PLAIN_AMOUNT.test(amount) &&
  Number(amount) > 0 &&
  Number(amount) <= MOST_AMOUNT;

function isEmptyReading(data: ExtractedExpenseData): boolean {
  return (
    (data.totalAmount ?? "").trim() === "" &&
    !data.vendorName?.trim() &&
    !data.vendorVat?.trim() &&
    data.lineItems.length === 0
  );
}

function currencyOf(v: string | null): string | null {
  const code = v?.trim() ?? "";
  return /^[A-Za-z]{3}$/.test(code) ? code.toUpperCase() : null;
}

/** The parts of a half-read file that are safe to keep. */
export interface UsableFields {
  amount?: string;
  issueDate?: string;
  currency?: string;
  documentNumber?: string;
  counterpartyName?: string;
  counterpartyTaxId?: string;
  /** A credit note is never drafted as an expense; a receipt is asked "Paid on?". */
  kind?:
    typeof SOURCE_RECORD_KIND.CREDIT_NOTE | typeof SOURCE_RECORD_KIND.RECEIPT;
  /** The words of the file that show it was paid, to show beside that question. */
  paymentQuote?: string;
}

/**
 * Keeps the parts of an incomplete reading that pass the full checks. Each part
 * is checked alone, so a good supplier survives a bad date.
 */
export function usableFields(
  data: ExtractedExpenseData,
  /** The company's day. */
  today: string,
): UsableFields {
  const amount = toAmount(data.totalAmount);
  const fields: UsableFields = {};
  if (usableTotal(amount)) fields.amount = amount;
  const issueDate = plausibleDate(data.date, new Date(today));
  if (issueDate) fields.issueDate = issueDate;
  const currency = currencyOf(data.currency);
  if (currency) fields.currency = currency;
  const number = clean(data.documentNumber, 100);
  if (number) fields.documentNumber = number;
  const name = clean(data.vendorName, 255);
  if (name) fields.counterpartyName = name;
  const taxId = clean(data.vendorVat, 50);
  if (taxId) fields.counterpartyTaxId = taxId;
  if (data.documentType === "credit_note") {
    fields.kind = SOURCE_RECORD_KIND.CREDIT_NOTE;
  }
  if (data.documentType === "receipt") {
    fields.kind = SOURCE_RECORD_KIND.RECEIPT;
  }
  const quote = proofQuoteOf(data, fields.amount ?? null, today);
  if (quote) fields.paymentQuote = quote;
  return fields;
}

/**
 * A wrong "not an invoice" verdict must not lose a real invoice. It needs an
 * empty or `other` reading; a half-read file is `incomplete` and stays for the
 * user. Control characters are rejected.
 */
export function classifyExtraction(
  data: ExtractedExpenseData,
  now: Date,
): Classification {
  if (data.documentType === "other" || isEmptyReading(data)) {
    return { kind: "not_invoice" };
  }

  const amount = toAmount(data.totalAmount);
  const issueDate = plausibleDate(data.date, now);
  const name = clean(data.vendorName, 255);
  const taxId = clean(data.vendorVat, 50);
  const number = clean(data.documentNumber, 100);
  if (
    !usableTotal(amount) ||
    !issueDate ||
    name === undefined ||
    taxId === undefined ||
    number === undefined ||
    (!name && !taxId)
  ) {
    return { kind: "incomplete" };
  }
  const kind =
    data.documentType === "receipt" || data.documentType === "credit_note"
      ? data.documentType
      : SOURCE_RECORD_KIND.INVOICE;
  return {
    kind: "complete",
    record: {
      kind,
      amount,
      currency: currencyOf(data.currency),
      issueDate,
      documentNumber: number,
      counterpartyName: name,
      counterpartyTaxId: taxId,
    },
  };
}
