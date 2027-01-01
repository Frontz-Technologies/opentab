/** A date falls inside a closed fiscal period. */
export class PeriodClosedError extends Error {
  constructor(
    readonly date: string,
    readonly startsOn: string,
    readonly endsOn: string,
  ) {
    super(`${date} is in the closed period ${startsOn} to ${endsOn}`);
    this.name = "PeriodClosedError";
  }
}

/** The closed period holds a payment whose payer the edit would change. */
export class PayerPeriodClosedError extends PeriodClosedError {}

/** A rate was taken against an organisation currency that is no longer the current one. */
export class BaseCurrencyChangedError extends Error {
  constructor() {
    super(
      "The organisation currency changed while the record was being prepared",
    );
    this.name = "BaseCurrencyChangedError";
  }
}

/** No such document in this organisation (another organisation's id looks the same). */
export class DocumentNotFoundError extends Error {
  constructor() {
    super("Document not found");
    this.name = "DocumentNotFoundError";
  }
}

/** The action is not allowed in the document's state; `allowed` is what is. */
export class InvalidTransitionError extends Error {
  constructor(
    readonly action: string,
    readonly allowed: string[],
    readonly kind: string,
    readonly status: string,
  ) {
    super(
      `Cannot ${action} a ${kind} that is ${status}; allowed: ${allowed.join(", ") || "none"}`,
    );
    this.name = "InvalidTransitionError";
  }
}

export type LinkErrorCode =
  | "pair"
  | "amount"
  | "currency"
  | "void_document"
  | "target_state"
  | "over_credit"
  | "contact_mismatch"
  | "external_target"
  | "amount_required"
  | "credit_empty";

/** The link is not allowed; `remaining` is what may still be credited (over_credit). */
export class InvalidLinkError extends Error {
  constructor(
    readonly code: LinkErrorCode,
    message: string,
    readonly remaining?: string,
  ) {
    super(message);
    this.name = "InvalidLinkError";
  }
}

/** A call repeated with the same attempt found the document it made, not in the state the call needs: `state` is draft, deleted or unpaid (a bill a repeat wants paid). */
export class ReplayedDocumentError extends Error {
  constructor(
    readonly documentId: string,
    readonly state: "draft" | "deleted" | "unpaid",
  ) {
    super(`The attempt made document ${documentId}, which is ${state}`);
    this.name = "ReplayedDocumentError";
  }
}

export type PaymentRefusal =
  | "invalid_amount"
  | "duplicate_allocation"
  | "allocation_exceeds_payment"
  | "direction_mismatch"
  | "currency_mismatch"
  | "exchange_rate_required"
  | "exchange_rate_invalid"
  | "not_payable"
  | "exceeds_open_balance"
  | "payment_voided"
  | "payment_not_found";

/** A payment or its void is refused; `code` says why, `remaining` is the open balance of exceeds_open_balance. */
export class PaymentRefusedError extends Error {
  constructor(
    readonly code: PaymentRefusal,
    message: string,
    readonly remaining?: string,
  ) {
    super(message);
    this.name = "PaymentRefusedError";
  }
}

export type ContentErrorCode =
  | "total_below_committed"
  | "too_many_decimals"
  | "line_too_large"
  | "total_too_large"
  | "unknown_currency"
  | "unknown_series"
  | "unknown_field"
  | "not_a_transition"
  | "invalid_status"
  | "currency_locked"
  | "recorded_amounts"
  | "exchange_rate_required"
  | "exchange_rate_invalid"
  | "stale_rate"
  | "changed_elsewhere"
  | "source_file_locked"
  | "empty_document"
  | "supplier_required"
  | "series_required"
  | "too_many_lines"
  | "due_before_issue"
  | "valid_until_before_issue"
  | "number_locked"
  | "key_other_kind"
  | "several_payments"
  | "amount_locked"
  | "invalid_date"
  | "exemption_reason_required"
  | "exemption_reason_unknown"
  | "exemption_reason_not_allowed"
  | "quantity_not_positive"
  | "file_in_use"
  | "file_gone"
  | "cannot_merge"
  | "unconfirmed_payment";

/** The content cannot be stored; `minimum` is the lowest payable total that fits (total_below_committed), `line` the number of the line at fault (exemption_reason_*, quantity_not_positive). */
export class InvalidContentError extends Error {
  constructor(
    readonly code: ContentErrorCode,
    message: string,
    readonly minimum?: string,
    readonly line?: number,
  ) {
    super(message);
    this.name = "InvalidContentError";
  }
}

/** The file belongs to another document that stands: `documentId` names it. */
export class FileInUseError extends InvalidContentError {
  constructor(readonly documentId: string) {
    super("file_in_use", "The file is on another document");
  }
}

/** The file has no stored bytes any more, or never had them: it has to be uploaded again. */
export class FileGoneError extends InvalidContentError {
  constructor() {
    super("file_gone", "The file is no longer stored");
  }
}

/** The database refused a row (duplicate number or key, a rule of the table): no raw SQL error escapes. */
export class DocumentConflictError extends Error {
  constructor(
    readonly code: "duplicate" | "rule" | "reference",
    readonly constraint: string | null,
  ) {
    super(
      code === "duplicate"
        ? "A document with this number or key exists"
        : "The document breaks a rule of its kind",
    );
    this.name = "DocumentConflictError";
  }
}

const CONFLICT = {
  "23505": "duplicate",
  "23514": "rule",
  "23503": "reference",
} as const;

/** Runs `fn`; unique, check and key violations become DocumentConflictError. */
export async function translateDbError<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const err = e as {
      code?: string;
      constraint_name?: string;
      constraint?: string;
      cause?: { code?: string; constraint_name?: string; constraint?: string };
    };
    const code = (err.cause?.code ?? err.code) as keyof typeof CONFLICT;
    if (code in CONFLICT) {
      const src = err.cause ?? err;
      throw new DocumentConflictError(
        CONFLICT[code],
        src.constraint_name ?? src.constraint ?? null,
      );
    }
    throw e;
  }
}

/** A search is refused: a status the kind does not have (`allowed` lists its own), a broken cursor, or a date range turned around. */
export class InvalidSearchError extends Error {
  constructor(
    readonly code:
      "unknown_status" | "bad_cursor" | "date_range" | "today_required",
    readonly allowed: readonly string[] = [],
  ) {
    super(`Search refused: ${code}`);
    this.name = "InvalidSearchError";
  }
}

/** A new closed period would share a day with one that is already closed. */
export class PeriodOverlapError extends Error {
  constructor() {
    super("The period overlaps a closed period");
    this.name = "PeriodOverlapError";
  }
}
