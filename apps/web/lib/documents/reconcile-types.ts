import type { InboundDocumentDirection } from "@opentab/db/schema";

export type DocType = "invoice" | "credit_note";

/**
 * Compares stored columns only, never a raw payload. Amounts are unsigned
 * decimal text in the document's currency; credit notes differ by `docType`.
 */
export interface DocumentIdentity {
  direction: InboundDocumentDirection;
  docType: DocType;
  /** `documentTaxIdKey` of the party (the supplier of a purchase); "" when none. */
  partyTaxId: string;
  partyName: string;
  /** `normalizeDocumentNumber`; "" when none. */
  number: string;
  /** The number as written, for a card; `number` is only for matching. */
  numberText?: string;
  /** The number without its series (`normalizeDocumentNumber` of `bare_number`); `number` when absent. */
  bareNumber?: string;
  issueDate: string | null;
  /** Upper case; null when not stated. */
  currency: string | null;
  /**
   * Comparable amount with two decimals; null when it cannot be compared (a
   * record with a review reason, or a file nobody could read).
   */
  amount: string | null;
  /** `amount` minus the withheld part, when something was withheld. */
  amountAfterWithholding?: string | null;
  /** The VAT the document books, unsigned; null = not stated. */
  bookedVat: string | null;
  sourceUid?: string | null;
  sourceMark?: string | null;
  /** A cancelled invoice or credit note: a candidate that never links. */
  cancelled?: boolean;
  /** Set on a stored record that needs a person: it only ever gives review. */
  reviewReason?: string | null;
  /** The stored row this identity came from, so a row is not its own candidate. */
  rowId?: string;
}

export interface Difference {
  /** `owed` and `withheld` are told of a bill alone. */
  field:
    | "amount"
    | "vat"
    | "owed"
    | "withheld"
    | "currency"
    | "date"
    | "number"
    | "party";
  /** The value already in OpenTab. */
  ours: string | null;
  /** The value on the arriving document. */
  theirs: string | null;
}

export type Target =
  | { type: "expense" | "invoice" | "credit_note" | "source"; id: string }
  /** A sale read from `document`: the id is a document id. */
  | { type: "invoice" | "credit_note"; id: string; document: true }
  /** A bill or supplier credit read from `document`: the id is a document id. */
  | { type: "expense"; id: string; document: true }
  | { type: "pending"; index: number };

/**
 * Why a decision is a review: source_differs (same UID or MARK booked with
 * other values), several (several documents fit), values_differ (same number,
 * other amount, currency or VAT), no_date (arriving document has no date),
 * series (bare number vs one with a series), number_differs (read alike, written
 * in other parts), no_tax_id / number_missing
 * (missing on one side). cancelled and needs_person never take a record.
 */
export const REVIEW_REASONS = [
  "source_differs",
  "several",
  "values_differ",
  "no_date",
  "series",
  "number_differs",
  "no_tax_id",
  "number_missing",
  "cancelled",
  "needs_person",
] as const;

export type ReviewReason = (typeof REVIEW_REASONS)[number];

/**
 * Why a write raised an amount_mismatch: lines_differ (a draft's record lines
 * add up to another total), draft_vat_differs (a fresh draft would book other
 * VAT, so none was made).
 */
export const WRITE_REASONS = ["lines_differ", "draft_vat_differs"] as const;

export type FlagReason = ReviewReason | (typeof WRITE_REASONS)[number];

export type Decision =
  | { kind: "new"; suggestion?: { expenseId: string; document?: true } }
  | {
      kind: "link";
      target: Target;
      via: "uid" | "mark" | "number_amount";
    }
  | {
      kind: "review";
      reason: ReviewReason;
      candidates: Target[];
      differences: Difference[];
      /** `several` only: what differs on each candidate, in the order of `candidates`. */
      each?: { target: Target; differences: Difference[] }[];
    };

/** An existing document the arriving one is compared with. */
export interface Candidate {
  target: Target;
  identity: DocumentIdentity;
}

/** A write the hook could not finish; the engine rolls the transaction back. */
export type WriteFailure = {
  failed: "lost" | "amount_differs";
  /** The expense a replayed key found, when the failure is about it. */
  expenseId?: string;
};
