import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { BaseCurrencyChangedError, InvalidContentError } from "./errors";
import { CURRENCIES, Money } from "./money";
import { DIRECTION, isRecordStatus, type Kind } from "./kinds";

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

/** The read of the organisation's own currency, the one whose rate is 1. */
export const baseCurrencyQuery = (db: Db, orgId: string) =>
  db
    .select({ base: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));

const RATE = /^\d+(\.\d+)?$/;

/** The rate of the organisation's own currency is 1: a stated rate says so or is none. */
export const isOwnRate = (stated: string | null | undefined) =>
  stated == null || (RATE.test(stated) && new Money(stated).eq(1));

/** The organisation's currency; throws when there is no such organisation. */
export async function orgCurrencyOf(db: Db, orgId: string): Promise<string> {
  const [org] = await baseCurrencyQuery(db, orgId);
  if (!org) throw new Error("Organisation not found");
  return org.base;
}

/**
 * The rate to store. The organisation's own currency is always 1 (another
 * stated rate is refused); a foreign currency never gets a rate by default:
 * the caller states it or looks it up. `rateBase` is the organisation
 * currency a looked-up rate was taken against; a typed rate has none.
 */
export async function resolveRate(
  db: Db,
  orgId: string,
  currency: string,
  rate: string | null | undefined,
  rateBase?: string,
): Promise<string> {
  const stated = rate != null && rate !== "";
  // The lock holds the currency still until the record is saved (see update_organisation_settings).
  const [org] = await baseCurrencyQuery(db, orgId).for("key share");
  if (rateBase && org?.base !== rateBase) {
    throw new BaseCurrencyChangedError();
  }
  if (org?.base === currency) {
    if (stated && !isOwnRate(rate)) {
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

/** Only a purchase document's number (the supplier's) is edited; a sale's comes from its series. */
export function assertNumberEditable(kind: Kind, number?: string | null) {
  if (number !== undefined && DIRECTION[kind] !== "purchase") {
    throw new InvalidContentError("number_locked", "A sale's number is fixed");
  }
}

/** A supplier is a contact or a name; "" and " " are none. */
export const hasSupplier = (d: {
  contactId?: string | null;
  counterpartyName?: string | null;
}): boolean => !!d.contactId || !!d.counterpartyName?.trim();

/** A booked purchase document names its supplier: a contact or a name. */
export function assertSupplier(
  d: {
    kind: Kind;
    status: string;
    contactId?: string | null;
    counterpartyName?: string | null;
  },
  optional = false,
): void {
  if (
    !optional &&
    DIRECTION[d.kind] === "purchase" &&
    isRecordStatus(d.status) &&
    !hasSupplier(d)
  ) {
    throw new InvalidContentError(
      "supplier_required",
      "A booked purchase document needs a supplier: a contact or a name",
    );
  }
}
