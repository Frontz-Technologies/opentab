// A mail draft has one 0% line, so a bill that the tax office reports later
// links to an expense that the VAT report misses. When the link is made, this
// gives that expense the lines and VAT the tax office has, as the builder
// would have made them for a new expense. Only what is missing is filled in:
// the total, category, notes and files stay.

import { ZodError } from "zod";
import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { isPurchaseRecord, purchaseNeedsPerson } from "./purchase-record";
import {
  lockExpenseWithMissingVat,
  type AfterLink,
  type Tx,
} from "@/lib/documents";
import type { PreparedVatFill } from "@/lib/documents/missing-vat";
import {
  prepareLineReplacement,
  writePreparedLineReplacement,
} from "@/lib/expenses";
import {
  BuildError,
  payloadAsInvoice,
  receivedExpenseLines,
} from "./received-builder";

/**
 * What a fill of the row would write, prepared without a transaction: the
 * document's lines, computed and summed. Null when the row is not a tax
 * office purchase the fill can serve, or the lines do not build or validate.
 * Throws on anything else, as the fill path does.
 */
function prepareFill(row: InboundDocument): PreparedVatFill | null {
  // A transmitted purchase is built with the same per-type VAT rules.
  if (
    row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED &&
    !isPurchaseRecord(row)
  ) {
    return null;
  }
  if (purchaseNeedsPerson(row)) return null;
  let prepared;
  try {
    prepared = prepareLineReplacement(
      receivedExpenseLines(row, payloadAsInvoice(row.rawPayloadJson)).items,
    );
  } catch (err) {
    if (err instanceof BuildError || err instanceof ZodError) return null;
    throw err;
  }
  return {
    total: prepared.total,
    taxAmount: prepared.taxAmount.toFixed(2),
    apply: async (tx, row, expenseId, options) => {
      const expense = await lockExpenseWithMissingVat(
        tx,
        row.orgId,
        expenseId,
        options?.allowEdited,
      );
      if (!expense) return false;
      if (
        row.currency &&
        row.currency.toUpperCase() !== expense.currencyCode.toUpperCase()
      ) {
        return false;
      }
      return writePreparedLineReplacement(
        tx,
        row.orgId,
        expenseId,
        prepared,
        expense.total,
      );
    },
  };
}

const fill = async (
  tx: Tx,
  row: InboundDocument,
  expenseId: string,
  options?: { allowEdited?: boolean },
) => {
  const prepared = prepareFill(row);
  if (!prepared) return;
  await prepared.apply(tx, row, expenseId, options);
};

/**
 * Runs in the transaction of a link, with the expense locked. Does nothing
 * unless the row is a tax office document and the expense still shows the
 * missing-VAT to-do untouched, in the same currency, and the document's lines
 * add up to the expense's own total. Safe to repeat: once filled, the VAT is
 * no longer missing. `prepare` says what the fill would write before the
 * link, for a screening that must know first.
 */
export const fillMissingVat: AfterLink = Object.assign(fill, {
  prepare: prepareFill,
});
