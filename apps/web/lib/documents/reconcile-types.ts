import type { InboundDocumentDirection } from "@opentab/db/schema";

export type DocType = "invoice" | "credit_note";

/**
 * What the engine compares, built only from stored columns (never from a raw
 * payload). Amounts are decimal text in the document's currency and unsigned:
 * a credit note is told apart by `docType`.
 */
export interface DocumentIdentity {
  direction: InboundDocumentDirection;
  docType: DocType;
  /** `normalizeTaxId` of the party (the supplier of a purchase); "" when none. */
  partyTaxId: string;
  partyName: string;
  /** `normalizeDocumentNumber`; "" when none. */
  number: string;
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
  field: "amount" | "vat" | "currency" | "date" | "number" | "party";
  /** The value already in OpenTab. */
  ours: string | null;
  /** The value on the arriving document. */
  theirs: string | null;
}

export type Target =
  | { type: "expense" | "invoice" | "credit_note" | "source"; id: string }
  | { type: "pending"; index: number };

export type ReviewReason =
  /** The same UID or MARK is booked, with other values. */
  | "source_differs"
  /** Several documents fit. */
  | "several"
  /** The same number, another amount, currency or VAT. */
  | "values_differ"
  /** The same number and values, but the arriving document has no date. */
  | "no_date"
  /** A bare number against one with a series. */
  | "series"
  /** A tax ID is missing on one side; number and amount agree. */
  | "no_tax_id"
  /** A number is missing on one side; supplier, amount and currency agree. */
  | "number_missing"
  /** The matching invoice or credit note is cancelled: it never takes a record. */
  | "cancelled"
  /** A document that needs a person never links. */
  | "needs_person";

export type Decision =
  | { kind: "new"; suggestion?: { expenseId: string } }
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
