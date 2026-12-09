import type { ExtractedExpenseData } from "@/lib/expenses";
import { SOURCE_RECORD_KIND } from "./types";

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

const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
// Control characters (NUL included) break the database and log lines.
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * "1 234,5 €" style text to a plain decimal with at most 2 places, or "".
 * More than 2 decimals ("1,234") could mean a thousands separator: it is
 * not guessed, the file stays for the user.
 */
function toAmount(v: string | null): string {
  const plain = (v ?? "").replace(/[€$£¥\s]/g, "").replace(",", ".");
  // Digits only: Number() would also take "0x10" or "1e3".
  if (!/^\d+(\.\d{1,2})?$/.test(plain)) return "";
  return Number(Number(plain).toFixed(2)).toString();
}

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
  /** Only set for a credit note, so it is never drafted as an expense. */
  kind?: typeof SOURCE_RECORD_KIND.CREDIT_NOTE;
}

/**
 * What can be kept from a reading that is `incomplete`: each part is checked
 * on its own, so a good supplier survives a bad date. Parts that fail the
 * same checks as a complete reading are left out.
 */
export function usableFields(
  data: ExtractedExpenseData,
  now: Date,
): UsableFields {
  const amount = toAmount(data.totalAmount);
  const fields: UsableFields = {};
  if (AMOUNT.test(amount) && Number(amount) > 0) fields.amount = amount;
  const issueDate = plausibleDate(data.date, now);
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
  return fields;
}

/**
 * Judges a model's reading of a file. A wrong "not an invoice" must not lose
 * a real invoice, so that verdict needs the reading to be empty or `other`;
 * a half-read file is `incomplete` and stays for the user. Text from the
 * model is untrusted: anything with control characters is not accepted.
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
    !AMOUNT.test(amount) ||
    Number(amount) <= 0 ||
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
