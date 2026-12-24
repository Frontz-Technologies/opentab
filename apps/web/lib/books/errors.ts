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
  ) {
    super(`Cannot ${action}; allowed: ${allowed.join(", ") || "none"}`);
    this.name = "InvalidTransitionError";
  }
}

/** The two documents cannot be linked this way, or the credited amount is not allowed. */
export class InvalidLinkError extends Error {
  constructor(message: string) {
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
  | "not_payable"
  | "exceeds_open_balance"
  | "payment_voided"
  | "payment_not_found";

/** A payment or its void is refused; `code` says why. */
export class PaymentRefusedError extends Error {
  constructor(
    readonly code: PaymentRefusal,
    message: string,
  ) {
    super(message);
    this.name = "PaymentRefusedError";
  }
}
