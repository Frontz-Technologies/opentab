import { z } from "zod";
import {
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocumentDirection,
} from "@opentab/db/schema";
import type { DocumentBadge } from "./badges";
import type { Difference } from "./reconcile-types";

const sources = Object.values(INBOUND_DOCUMENT_SOURCE) as [string, ...string[]];
const directions = Object.values(INBOUND_DOCUMENT_DIRECTION) as [
  InboundDocumentDirection,
  ...InboundDocumentDirection[],
];

/**
 * What a source record is. Closed on purpose: an unknown or misspelt kind
 * must be rejected, never treated as an ordinary invoice. Only `invoice` and
 * `receipt` records may become expenses; a `credit_note` never does (an issued
 * one may become a credit note).
 */
export const SOURCE_RECORD_KIND = {
  INVOICE: "invoice",
  RECEIPT: "receipt",
  CREDIT_NOTE: "credit_note",
} as const;

const kinds = Object.values(SOURCE_RECORD_KIND) as [string, ...string[]];

/**
 * Why a purchase record is left to a person instead of a match. Short codes:
 * they are stored on the source row.
 */
export const SOURCE_REVIEW_REASON = {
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

export type SourceReviewReason =
  (typeof SOURCE_REVIEW_REASON)[keyof typeof SOURCE_REVIEW_REASON];

const reviewReasons = Object.values(SOURCE_REVIEW_REASON) as [
  SourceReviewReason,
  ...SourceReviewReason[],
];

/** Largest source file accepted, in bytes (25 MB). */
export const SOURCE_FILE_MAX_BYTES = 25 * 1024 * 1024;

// Control characters (including NUL) break the database or log lines.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * A string with a length cap, no control characters and no lone surrogate
 * (half an emoji), which PostgreSQL refuses.
 */
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => !CONTROL_CHARS.test(v), "Control characters not allowed")
    .refine((v) => v.isWellFormed(), "Broken Unicode text not allowed");

/** True when every key and string value in parsed JSON is well-formed Unicode. */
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

/** `YYYY-MM-DD` that is a real calendar date. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  }, "Not a calendar date");

/** Raw payload must serialise to JSON that PostgreSQL can store. */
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

/** A source record, already normalised by its connector. */
export const sourceRecordSchema = z.object({
  source: z.enum(sources),
  externalRef: text(255).min(1),
  /** Whether the business is the buyer or the seller. Every connector states it. */
  direction: z.enum(directions),
  /** The tax authority's own UID string, as sent; never computed. */
  sourceUid: text(100).nullish(),
  /** The number as the source states it, without its series when the source sends the series apart. */
  bareNumber: text(100).nullish(),
  /** Withheld part of the total, unsigned; "0.00" when nothing is withheld, null for sources without the field. */
  withheldAmount: z
    .string()
    .regex(/^\d{1,10}(\.\d{1,2})?$/)
    .nullish(),
  kind: z.enum(kinds),
  counterpartyTaxId: text(50).nullish(),
  counterpartyName: text(255).nullish(),
  /**
   * What the document cost, as a non-negative decimal that fits numeric(12,2),
   * unsigned (a credit note's sign comes from its kind). Comparable with other
   * documents only when `reviewReason` is null; on a review record it is the
   * source total, for display.
   */
  amount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  /**
   * Total as printed on the source record: display and audit, never matching.
   * Unsigned, like `selfAssessedVat` and `bookedVat`: a credit note's sign
   * comes from its kind.
   */
  sourceGrossAmount: z
    .string()
    .regex(/^\d{1,10}(\.\d{1,2})?$/)
    .nullish(),
  /** VAT the buyer accounts for on a reverse-charge purchase, apart from supplier VAT, in the record's currency. */
  selfAssessedVat: z
    .string()
    .regex(/^\d{1,10}(\.\d{1,2})?$/)
    .nullish(),
  /**
   * The VAT the source says this document books, in the record's currency:
   * the summary VAT for a received document or a sale, the reading's value
   * for a purchase. A link needs the expense's VAT to match it. Null or
   * absent when the source does not state it (a record left to a person).
   */
  bookedVat: z
    .string()
    .regex(/^\d{1,10}(\.\d{1,2})?$/)
    .nullish(),
  /**
   * Why the record needs a person instead of a match (a short code); null or
   * absent when `amount` is comparable. A record with a reason never links.
   */
  reviewReason: z.enum(reviewReasons).nullish(),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .nullish(),
  issueDate: isoDate,
  /** Series and number joined by the caller, as printed. */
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
  | { kind: "created"; inboundDocumentId: string; expenseId: string }
  // An external invoice made from an issued record. Never numbered or sent.
  | { kind: "created_invoice"; inboundDocumentId: string; invoiceId: string }
  // An external credit note made from an issued credit note record.
  | {
      kind: "created_credit_note";
      inboundDocumentId: string;
      creditNoteId: string;
    }
  | {
      kind: "linked";
      inboundDocumentId: string;
      expenseId?: string;
      invoiceId?: string;
      creditNoteId?: string;
    }
  | { kind: "flagged"; inboundDocumentId: string; flagIds: string[] }
  | { kind: "duplicate"; inboundDocumentId: string }
  | { kind: "ignored"; inboundDocumentId: string }
  // Issued record with no canonical match: kept for review, nothing is created.
  | { kind: "unmatched"; inboundDocumentId: string };

export type ExceptionKind =
  | "expense_missing_receipt"
  | "expense_missing_category"
  | "expense_missing_vat"
  | "issued_missing_pdf"
  | "received_missing_pdf"
  | "unprocessed_source_record"
  | "open_flag";

/** The amounts stored on a flag when it was raised. */
export type FlagDetail = {
  documentAmount: string | null;
  canonicalAmount: string | null;
  /** The VAT the source says the document books, and the VAT of the expense; null when not stored. */
  documentVat: string | null;
  canonicalVat: string | null;
  /** Both VATs are stored and the expense does not book the record's (the one rule, `bookedVatAgrees`). */
  vatDiffers: boolean;
  /** The sale review found the matching invoice cancelled: the amounts agree and say nothing. */
  cancelled?: boolean;
  /** What a sale review found different from the matching invoice or credit note. */
  differences?: Difference[];
  /** Why the card was raised (a decision reason, or the write that raised it). */
  reason?: string;
  /** `several`: how many documents fit; `candidates` keeps only the first ones. */
  candidateCount?: number;
  /** `several`: the documents that fit, each with what differs on it. */
  candidates?: {
    type: "expense" | "invoice" | "credit_note";
    id: string;
    differences: Difference[];
  }[];
};

export type ExceptionRow = {
  kind: ExceptionKind;
  expenseId: string | null;
  /** `suggested_match` only: the older expense the draft may be. */
  relatedExpenseId: string | null;
  invoiceId: string | null;
  creditNoteId: string | null;
  inboundDocumentId: string | null;
  flagId: string | null;
  /** The flag's kind for an `open_flag` row. */
  flagKind: string | null;
  flagDetail: FlagDetail | null;
  /** ISO date used for the period filter, when the row has one. */
  date: string | null;
};

export type DocumentRow = {
  type: "expense" | "invoice" | "source";
  id: string;
  /** Null for a source row that has no issue date yet. */
  date: string | null;
  number: string | null;
  counterparty: string | null;
  /** Null for a source row that has no amount yet. */
  amount: string | null;
  currency: string | null;
  /** Stored file name of a source row, shown when nothing else identifies it. */
  fileName: string | null;
  /** Distinct origins: "opentab" for in-app records plus linked source names. */
  foundIn: string[];
  /** Where the document is found, for display: myDATA, Email, Upload, OpenTab. */
  badges: DocumentBadge[];
};
