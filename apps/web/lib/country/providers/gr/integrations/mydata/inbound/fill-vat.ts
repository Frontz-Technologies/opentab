// A mail draft has one 0% line, so the VAT report misses it. When a tax office
// bill links to it, this fills in the bill's lines and VAT; total, category,
// notes and files stay.

import { ZodError } from "zod";
import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { isPurchaseRecord } from "./purchase-record";
import {
  lockExpenseWithMissingVat,
  type AfterLink,
  type PreparedVatFill,
  type Tx,
} from "@/lib/documents";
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
 * What a fill would write, prepared without a transaction. Null when the row is
 * not a tax office purchase the fill can serve, or the lines do not build or
 * validate. Throws on anything else.
 */
function prepareFill(row: InboundDocument): PreparedVatFill | null {
  // A transmitted purchase is built with the same per-type VAT rules.
  if (
    row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED &&
    !isPurchaseRecord(row)
  ) {
    return null;
  }
  if (row.reviewReason !== null) return null;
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
    taxAmount: prepared.taxAmount,
    replacement: prepared,
    apply: async (tx, row, expenseId) => {
      const expense = await lockExpenseWithMissingVat(tx, row.orgId, expenseId);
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
        // A credit note's expense is negative: the lines are written negated.
        { credit: row.kind === "credit_note" },
      );
    },
  };
}

const fill = async (tx: Tx, row: InboundDocument, expenseId: string) => {
  const prepared = prepareFill(row);
  if (!prepared) return;
  await prepared.apply(tx, row, expenseId);
};

/**
 * Runs in the link transaction with the expense locked; safe to repeat. Does
 * nothing unless the row is a tax office document, the expense still has its
 * untouched missing-VAT to-do, the currency matches, and the lines sum to the
 * expense total.
 */
export const fillMissingVat: AfterLink = Object.assign(fill, {
  prepare: prepareFill,
});
