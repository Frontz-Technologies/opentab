import { z } from "zod";
import type { DateBasis } from "./source-date";
import {
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_SOURCE,
  type InboxItemSource,
  type InboxItemDirection,
  INBOX_CREDIT_PARK_REASON,
} from "@opentab/db/schema";
import type { Difference } from "./reconcile-types";

/** An amount as `numeric(15,2)` holds it, unsigned. */
export const PLAIN_AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;

const sources = Object.values(INBOX_ITEM_SOURCE) as [
  InboxItemSource,
  ...InboxItemSource[],
];
const directions = Object.values(INBOX_ITEM_DIRECTION) as [
  InboxItemDirection,
  ...InboxItemDirection[],
];

/**
 * Closed on purpose: an unknown kind is rejected, never treated as an invoice.
 * Only `invoice` and `receipt` may become expenses.
 */
export const SOURCE_RECORD_KIND = {
  INVOICE: "invoice",
  RECEIPT: "receipt",
  CREDIT_NOTE: "credit_note",
} as const;

export type SourceRecordKind =
  (typeof SOURCE_RECORD_KIND)[keyof typeof SOURCE_RECORD_KIND];

const kinds = Object.values(SOURCE_RECORD_KIND) as [
  SourceRecordKind,
  ...SourceRecordKind[],
];

/**
 * Why a purchase record is left to a person. Short codes, stored on the row.
 */
export const SOURCE_REVIEW_REASON = {
  /** VAT on lines, and no line marked as the buyer's own calculation. */
  SUPPLIER_VAT_CHARGED: "supplier_vat_charged",
  /** The base of the calculation lines is not the base of the other lines. */
  BASE_DIFFERS: "base_differs",
  TOTALS_DIFFER: "totals_differ",
  GROSS_DIFFERS: "gross_differs",
  /** Fees, stamp duty, other taxes, deductions or withholding are present. */
  EXTRA_CHARGES: "extra_charges",
  /** The record arrived in a form that cannot be read: only its name is kept. */
  INVALID_SOURCE: "invalid_source",
} as const;

export type SourceReviewReason =
  (typeof SOURCE_REVIEW_REASON)[keyof typeof SOURCE_REVIEW_REASON];

const reviewReasons = Object.values(SOURCE_REVIEW_REASON) as [
  SourceReviewReason,
  ...SourceReviewReason[],
];

export const SOURCE_FILE_MAX_BYTES = 25 * 1024 * 1024;

// Control characters (including NUL) break the database and log lines.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * A capped string without control characters or a lone surrogate (half an
 * emoji), which PostgreSQL refuses.
 */
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => !CONTROL_CHARS.test(v), "Control characters not allowed")
    .refine((v) => v.isWellFormed(), "Broken Unicode text not allowed");

function jsonIsWellFormed(value: unknown): boolean {
  if (typeof value === "string") return value.isWellFormed();
  if (Array.isArray(value)) return value.every(jsonIsWellFormed);
  if (value !== null && typeof value === "object") {
    return Object.entries(value).every(
      ([k, v]) => k.isWellFormed() && jsonIsWellFormed(v),
    );
  }
  return true;
}

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  }, "Not a calendar date");

const rawPayload = z.unknown().refine((v) => {
  try {
    const json = JSON.stringify(v);
    if (json === undefined) return true;
    // jsonb rejects a NUL escape inside strings.
    if (json.includes("\\u0000")) return false;
    // JSON writes a lone surrogate as an escape, so read it back to see it.
    return jsonIsWellFormed(JSON.parse(json));
  } catch {
    return false;
  }
}, "Payload is not storable JSON");

export const sourceRecordSchema = z.object({
  /** Whether the record says it was paid on the spot; null when it names no way of paying. */
  paidOnSpot: z.boolean().nullish(),
  /** Why a credit note cannot be built; null when the record does not show it. */
  creditParkReason: z.enum(INBOX_CREDIT_PARK_REASON).nullish(),
  source: z.enum(sources),
  externalRef: text(255).min(1),
  direction: z.enum(directions),
  /** The tax authority's own UID string, as sent; never computed. */
  sourceUid: text(100).nullish(),
  /** The number without its series, when the source sends the series apart. */
  bareNumber: text(100).nullish(),
  /** Withheld part of the total, unsigned; null for sources without the field. */
  withheldAmount: z.string().regex(PLAIN_AMOUNT).nullish(),
  kind: z.enum(kinds),
  counterpartyTaxId: text(50).nullish(),
  counterpartyName: text(255).nullish(),
  /** ISO 3166-1 alpha-2, as the source states it. */
  counterpartyCountry: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullish(),
  /**
   * What the document cost: unsigned (a credit note's sign comes from its kind).
   * Comparable only when `reviewReason` is null; otherwise the source total.
   */
  amount: z.string().regex(PLAIN_AMOUNT),
  /**
   * Total as printed on the source record: display and audit, never matching.
   */
  sourceGrossAmount: z.string().regex(PLAIN_AMOUNT).nullish(),
  /** VAT the buyer accounts for on a reverse-charge purchase, apart from supplier VAT. */
  selfAssessedVat: z.string().regex(PLAIN_AMOUNT).nullish(),
  /**
   * The VAT the source says this document books; a link needs the expense's VAT
   * to match it. Null when the source does not state it.
   */
  bookedVat: z.string().regex(PLAIN_AMOUNT).nullish(),
  /**
   * Why the record needs a person instead of a match; null when `amount` is
   * comparable. A record with a reason never links.
   */
  reviewReason: z.enum(reviewReasons).nullish(),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .nullish(),
  issueDate: isoDate,
  /** Series and number, joined as printed. */
  documentNumber: text(100).nullish(),
  rawPayload: rawPayload.optional(),
  file: z
    .object({
      buffer: z
        .instanceof(Buffer)
        .refine((b) => b.length > 0, "File is empty")
        .refine((b) => b.length <= SOURCE_FILE_MAX_BYTES, "File is too large"),
      name: text(255).min(1),
      mimeType: text(100).min(1),
    })
    .optional(),
});

export type SourceRecordInput = z.input<typeof sourceRecordSchema>;
export type SourceRecord = z.output<typeof sourceRecordSchema>;

export type IngestOutcome =
  | { kind: "created"; inboxItemId: string; expenseId: string }
  | { kind: "created_invoice"; inboxItemId: string; invoiceId: string }
  | {
      kind: "created_credit_note";
      inboxItemId: string;
      creditNoteId: string;
    }
  | {
      kind: "linked";
      inboxItemId: string;
      expenseId?: string;
      invoiceId?: string;
      creditNoteId?: string;
    }
  | { kind: "flagged"; inboxItemId: string; flagIds: string[] }
  | { kind: "duplicate"; inboxItemId: string }
  | { kind: "ignored"; inboxItemId: string }
  | { kind: "unmatched"; inboxItemId: string };

export type ExceptionKind =
  | "expense_missing_receipt"
  | "expense_missing_category"
  | "expense_missing_vat"
  | "issued_missing_pdf"
  | "received_missing_pdf"
  | "unprocessed_source_record"
  | "open_flag";

export type FlagDetail = {
  documentAmount: string | null;
  canonicalAmount: string | null;
  documentVat: string | null;
  canonicalVat: string | null;
  /** Both VATs are stored and the expense does not book the record's. */
  vatDiffers: boolean;
  /** The matching invoice is cancelled: the amounts agree and say nothing. */
  cancelled?: boolean;
  /** `cancelled_in_source`: a closed period holds the cancellation back. */
  waiting?: boolean;
  differences?: Difference[];
  reason?: string;
  /** `payment_doubted`: the words of the file that paid the bill. */
  quote?: string;
  /** `payment_doubted`: the payment asked about. */
  paymentId?: string;
  /** `several`: how many documents fit; `candidates` keeps only the first. */
  candidateCount?: number;
  candidates?: {
    type: "expense" | "invoice" | "credit_note";
    id: string;
    differences: Difference[];
  }[];
};

export type ExceptionRow = {
  kind: ExceptionKind;
  expenseId: string | null;
  /** The document a fix row is about (the same id as `expenseId`). */
  documentId?: string;
  /** Its kind, on a fix row about an expense. */
  documentKind?: "bill" | "supplier_credit";
  /** `suggested_match` only: the older expense the draft may be. */
  relatedDocumentId: string | null;
  invoiceId: string | null;
  creditNoteId: string | null;
  inboxItemId: string | null;
  flagId: string | null;
  flagKind: string | null;
  flagDetail: FlagDetail | null;
  date: string | null;
};

export type DocumentRow = {
  type: "expense" | "invoice" | "source";
  id: string;
  /** The day the list counts the row in (`listDay`). */
  date: string;
  dateBasis: DateBasis;
  number: string | null;
  counterparty: string | null;
  /** Null for a source row with no amount yet. */
  amount: string | null;
  currency: string | null;
  fileName: string | null;
  foundIn: string[];
};
