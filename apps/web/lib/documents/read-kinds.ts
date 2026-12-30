import { PURCHASE_KINDS, type Kind } from "@/lib/books";

/**
 * Kinds whose rows in `document` the list, search and to-do readers return.
 * A kind is added only once the screens that act on its rows exist; empty
 * means the readers read only the old tables.
 *
 * `documents-read-gate-guard.test.ts` reads this constant: for each kind in it,
 * no file may read the kind's old `matched_*_id` column without `document_id`,
 * and its list of duties (readers the scan cannot see) must be empty.
 *
 * Before adding a kind, also change what the gate does not cover: the screens
 * behind list rows and to-do cards (ExceptionRow carries the document id in
 * expenseId or invoiceId), `listExpenseIssueKinds` and `expenseIssueCondition`
 * (old expenses only), the matching engine candidates and links, and the
 * missing-VAT fill after a link.
 */
export const DOCUMENT_READ_KINDS: readonly Kind[] = ["invoice", "credit_note"];

/** Sale kinds the list shows. Credit and debit notes stay off until they have detail pages. */
const LISTED_SALE_KINDS: readonly Kind[] = ["invoice"];

/** The side of the list a `document` row lands on: sales (`invoice`) or purchases (`expense`). */
export type ListSide = "expense" | "invoice";

/** The enabled kinds that appear on one side of the list. */
export function listedKinds(
  side: ListSide,
  enabled: readonly Kind[] = DOCUMENT_READ_KINDS,
): Kind[] {
  const ofSide = side === "invoice" ? LISTED_SALE_KINDS : PURCHASE_KINDS;
  return enabled.filter((k) => ofSide.includes(k));
}
