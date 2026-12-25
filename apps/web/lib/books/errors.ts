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
  | "over_credit";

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
  | "unknown_currency"
  | "unknown_series"
  | "unknown_field"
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
  | "invalid_date"
  | "replay_conflict";

/** The content cannot be stored; `minimum` is the lowest payable total that fits (total_below_committed). */
export class InvalidContentError extends Error {
  constructor(
    readonly code: ContentErrorCode,
    message: string,
    readonly minimum?: string,
    /** replay_conflict: the stored document a repeated request found, and its state. */
    readonly found?: { documentId: string; state: string },
  ) {
    super(message);
    this.name = "InvalidContentError";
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
    readonly code: "unknown_status" | "bad_cursor" | "date_range",
    readonly allowed: readonly string[] = [],
  ) {
    super(`Search refused: ${code}`);
    this.name = "InvalidSearchError";
  }
}
