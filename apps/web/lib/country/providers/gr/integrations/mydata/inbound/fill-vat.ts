// A mail draft has one 0% line, so a bill that the tax office reports later
// links to an expense that the VAT report misses. When the link is made, this
// gives that expense the lines and VAT the tax office has, as the builder
// would have made them for a new expense. Only what is missing is filled in:
// the total, category, notes and files stay.

import { INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";
import { isPurchaseRecord, purchaseNeedsPerson } from "./purchase-record";
import { lockExpenseWithMissingVat, type AfterLink } from "@/lib/documents";
import { replaceExpenseLines } from "@/lib/expenses";
import {
  BuildError,
  payloadAsInvoice,
  receivedExpenseLines,
} from "./received-builder";

/**
 * Runs in the transaction of a link, with the expense locked. Does nothing
 * unless the row is a tax office document and the expense still shows the
 * missing-VAT to-do untouched, in the same currency, and the document's lines
 * add up to the expense's own total. Safe to repeat: once filled, the VAT is
 * no longer missing.
 */
export const fillMissingVat: AfterLink = async (
  tx,
  row,
  expenseId,
  options,
) => {
  // A transmitted purchase is built with the same per-type VAT rules.
  if (
    row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED &&
    !isPurchaseRecord(row)
  ) {
    return;
  }
  if (purchaseNeedsPerson(row)) return;
  const expense = await lockExpenseWithMissingVat(
    tx,
    row.orgId,
    expenseId,
    options?.allowEdited,
  );
  if (!expense) return;
  if (
    row.currency &&
    row.currency.toUpperCase() !== expense.currencyCode.toUpperCase()
  ) {
    return;
  }
  let items;
  try {
    items = receivedExpenseLines(
      row,
      payloadAsInvoice(row.rawPayloadJson),
    ).items;
  } catch (err) {
    if (err instanceof BuildError) return;
    throw err;
  }
  await replaceExpenseLines(tx, row.orgId, expenseId, items, expense.total);
};
