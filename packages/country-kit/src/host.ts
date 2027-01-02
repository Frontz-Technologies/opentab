export interface HostFetchInit {
  method?: "GET" | "HEAD" | "POST";
  headers?: Record<string, string>;
  body?: string;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

export interface HostFetchResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** Fixed error codes of the host port; never carries a URL or a secret. */
export type HostErrorCode =
  | "host_not_allowed"
  | "timeout"
  | "too_large"
  | "redirect"
  | "setup"
  | "fetch_failed";

export class HostError extends Error {
  name = "HostError";
  constructor(readonly code: HostErrorCode) {
    super(code);
  }
}

export interface HostLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
  /** Start a timer. Returns a function to call when done. */
  time(
    operation: string,
  ): (message?: string, data?: Record<string, unknown>) => void;
}

/**
 * What core gives a country package. One instance per package, limited to the
 * outbound hosts that package declares. The port grows with its callers; a
 * package never reaches the database or core modules.
 */
export interface CountryHost {
  /** HTTPS to a declared host only. Throws HostError, never returns a body for another host. */
  fetch(url: string, init?: HostFetchInit): Promise<HostFetchResponse>;
  log(name: string): HostLogger;
}

/** What a stored source record became: ids only. */
export type SourceOutcome =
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

export type BookOutcome =
  | SourceOutcome
  /** Not to be booked; or another write holds the turn, so the next run tries. */
  | { kind: "unchanged" }
  /** A re-read record was stored and nothing else followed. */
  | { kind: "updated" }
  | { kind: "busy" }
  | { kind: "refused"; code: string };

export type SentOutcome = {
  kind:
    | "confirmed"
    | "settled_cancelled"
    | "differs"
    | "cancelled"
    | "unchanged"
    | "busy";
};

export type CreditOutcome =
  { kind: "linked" | "unchanged" | "busy" } | { kind: "refused"; code: string };

export type CancelResult = {
  kind:
    | "voided"
    | "waiting"
    | "carded"
    | "answered"
    | "unchanged"
    | "failed"
    | "busy";
};

/** The books as a sync writes them, bound to one organisation. */
export interface SourceRecords {
  /** Books a stored record; throws when the booking failed unexpectedly. */
  book(inboxItemId: string): Promise<BookOutcome>;
  /** Stores what a re-read record says and follows it, in one write. */
  correct(
    inboxItemId: string,
    record: object,
    manualOnly?: boolean,
  ): Promise<BookOutcome>;
  /** Writes what a stored record says of our sent document. */
  confirmSent(inboxItemId: string, documentId: string): Promise<SentOutcome>;
  /** Links a stored credit to the documents it names. */
  linkCredit(inboxItemId: string): Promise<CreditOutcome>;
  /**
   * Applies a cancellation: the stated one, else the one the record holds.
   * `gaveUp`: no run will book the record any more.
   */
  cancel(
    inboxItemId: string,
    cancellationMark?: string,
    gaveUp?: boolean,
  ): Promise<CancelResult>;
}
