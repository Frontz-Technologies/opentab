import { PURCHASE_KINDS } from "../books/basis";
import type { Kind } from "../books/kinds";

/**
 * The kinds whose rows in `document` the shared readers return. A row shows
 * only once the code that acts on it exists (rule CH2): an empty list means
 * the readers behave exactly as before. D2a adds `invoice`, E2a adds `bill` and
 * `supplier_credit`; the matching engine and to-do cards (B2b, B2c) go first.
 */
export const DOCUMENT_READ_KINDS: readonly Kind[] = [];

/**
 * What the list shows, as the old tables did: invoices, and bills with supplier
 * credits (the old expenses). Credit and debit notes were never listed; they
 * join with their detail pages.
 */
export const LISTED_SALE_KINDS: readonly Kind[] = ["invoice"];

/** Both sides share this key type: an invoice row or an expense row. */
export type ListSide = "expense" | "invoice";

/** The enabled kinds that appear on one side of the list. */
export function listedKinds(
  side: ListSide,
  enabled: readonly Kind[] = DOCUMENT_READ_KINDS,
): Kind[] {
  const ofSide = side === "invoice" ? LISTED_SALE_KINDS : PURCHASE_KINDS;
  return enabled.filter((k) => ofSide.includes(k));
}
