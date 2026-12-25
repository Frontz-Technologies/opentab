import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { InvalidContentError } from "./errors";
import { Money } from "./money";
import { DIRECTION, isRecordStatus, type Kind } from "./kinds";

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

/** An ISO 4217 code this runtime knows; anything else is refused before it reaches a column. */
export function assertCurrency(code: string): void {
  if (!CURRENCIES.has(code)) {
    throw new InvalidContentError(
      "unknown_currency",
      "The currency is not a known ISO 4217 code",
    );
  }
}

/** A caller (an agent, a form) passes only the listed fields; the rest is refused, not written. */
export function assertKnownFields(
  input: object,
  allowed: readonly string[],
): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length > 0) {
    throw new InvalidContentError(
      "unknown_field",
      `Not a field of a document: ${extra.join(", ")}`,
    );
  }
}

/**
 * The rate to store. The organisation's own currency is always 1 (another
 * stated rate is refused); a foreign currency never gets a rate by default:
 * the caller states it or looks it up.
 */
export async function resolveRate(
  db: Db,
  orgId: string,
  currency: string,
  rate: string | null | undefined,
): Promise<string> {
  const stated = rate != null && rate !== "";
  const [org] = await db
    .select({ base: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (org?.base === currency) {
    if (stated && !new Money(rate).eq(1)) {
      throw new InvalidContentError(
        "exchange_rate_invalid",
        "The organisation's own currency has the rate 1",
      );
    }
    return "1";
  }
  if (stated) return rate;
  throw new InvalidContentError(
    "exchange_rate_required",
    "A document in a foreign currency needs an exchange rate",
  );
}

/** What a document must be, whether it is new or edited: the due date and the validity do not precede the issue date. */
export function assertDateOrder(d: {
  issueDate: string;
  dueDate?: string | null;
  validUntil?: string | null;
}): void {
  if (d.dueDate && d.dueDate < d.issueDate) {
    throw new InvalidContentError(
      "due_before_issue",
      "The due date is before the issue date",
    );
  }
  if (d.validUntil && d.validUntil < d.issueDate) {
    throw new InvalidContentError(
      "valid_until_before_issue",
      "The validity ends before the issue date",
    );
  }
}

/** The longest note a caller may write; a longer one that is already stored may stay as it is. */
export const MAX_NOTE_LENGTH = 4000;
const NOTE_FIELDS = ["notes", "terms", "internalNotes", "reasonNote"] as const;

/** A new or changed note is at most MAX_NOTE_LENGTH long; a stored longer one can be sent back unchanged. */
export function assertNotesFit(
  changes: Partial<Record<(typeof NOTE_FIELDS)[number], string | null>>,
  stored: Record<(typeof NOTE_FIELDS)[number], string | null>,
): void {
  for (const field of NOTE_FIELDS) {
    const next = changes[field];
    if (next && next.length > MAX_NOTE_LENGTH && next !== stored[field]) {
      throw new InvalidContentError(
        "text_too_long",
        `${field} is longer than ${MAX_NOTE_LENGTH} characters`,
      );
    }
  }
}

/** A booked purchase document names its supplier: a contact or a name. */
export function assertSupplier(d: {
  kind: Kind;
  status: string;
  contactId?: string | null;
  counterpartyName?: string | null;
}): void {
  if (
    DIRECTION[d.kind] === "purchase" &&
    isRecordStatus(d.status) &&
    !d.contactId &&
    !d.counterpartyName?.trim()
  ) {
    throw new InvalidContentError(
      "supplier_required",
      "A booked purchase document needs a supplier: a contact or a name",
    );
  }
}
