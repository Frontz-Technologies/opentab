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
  receivedRecordInput,
} from "./received-builder";
import { fromCents, toCents, ZERO } from "./money-cents";

type Content = PreparedVatFill["content"];

/**
 * The record's lines as expense items: the tax rows beside VAT become one item
 * at no VAT, and what is withheld stays off the cost.
 */
function expenseItemsOf({ lines }: Content) {
  const items = lines.map((line) => {
    const vat = line.taxes.find((t) => t.taxType === "vat");
    return {
      name: line.name,
      description: line.description ?? "",
      quantity: "1",
      unitPrice: line.netAmount,
      taxRate: vat?.rate ?? "0.00",
      taxAmount: vat?.amount ?? "0.00",
    };
  });
  const charges = lines
    .flatMap((line) => line.taxes)
    .filter((t) => t.taxType !== "vat" && t.taxType !== "withholding")
    .reduce((sum, t) => sum + toCents(t.amount), ZERO);
  if (charges > ZERO) {
    items.push({
      name: lines[0].name,
      description: "Fees, stamp duty and other charges",
      quantity: "1",
      unitPrice: fromCents(charges),
      taxRate: "0.00",
      taxAmount: "0.00",
    });
  }
  return items.map((item, sortOrder) => ({ ...item, sortOrder }));
}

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
  let content: Content;
  let prepared;
  try {
    ({ content } = receivedRecordInput(
      row,
      payloadAsInvoice(row.rawPayloadJson),
    ));
    prepared = prepareLineReplacement(expenseItemsOf(content));
  } catch (err) {
    if (err instanceof BuildError || err instanceof ZodError) return null;
    throw err;
  }
  return {
    content,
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
