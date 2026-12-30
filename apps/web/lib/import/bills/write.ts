import type { Db } from "@opentab/db";
import {
  createBill,
  InvalidContentError,
  Money,
  ReplayedDocumentError,
  type NewDocument,
} from "@/lib/books";
import { matchSupplier } from "@/lib/expenses";
import { cellText } from "../core/cell-text";

/** One validated row of a bills file, with its category and rate resolved. */
export type BillRow = Record<string, unknown>;

/** A row the importer itself refuses; `key` is a message key of "import". */
export class BillRefused extends Error {
  constructor(
    readonly key: string,
    readonly values: Record<string, string> = {},
  ) {
    super(key);
    this.name = "BillRefused";
  }
}

/** The file's amounts as one stated line; refused when they do not add up. */
function billContent(row: BillRow, name: string): NewDocument["content"] {
  const total = new Money(String(row.total));
  const vat = new Money(cellText(row.taxAmount) || "0");
  const net = new Money(cellText(row.subtotal) || total.minus(vat).toFixed(2));
  if (net.plus(vat).minus(total).abs().gt("0.01")) {
    throw new BillRefused("errorTotalDiffers", {
      number: name,
      fileTotal: total.toFixed(2),
      linesTotal: net.plus(vat).toFixed(2),
    });
  }
  if (net.isZero() && !vat.isZero()) throw new BillRefused("errorRowRefused");
  const rate = vat.isZero() ? "0.00" : vat.times(100).div(net).toFixed(2);
  const netAmount = net.toFixed(2);
  return {
    mode: "recorded",
    lines: [
      {
        name,
        quantity: "1",
        unitPrice: netAmount,
        netAmount,
        taxes: [
          {
            taxType: "vat",
            categoryCode: vat.isZero() ? "Z" : "S",
            rate,
            baseAmount: netAmount,
            amount: vat.toFixed(2),
          },
        ],
      },
    ],
  };
}

async function documentOf(
  tx: Db,
  orgId: string,
  row: BillRow,
): Promise<NewDocument> {
  const taxId = cellText(row.supplierVat) || null;
  const supplier = cellText(row.supplierName) || taxId;
  const number = cellText(row.supplierInvoiceNumber) || null;
  const contact = taxId ? await matchSupplier(tx, orgId, taxId, null) : null;
  return {
    orgId,
    kind: "bill",
    origin: "import",
    contactId: contact?.contactId ?? null,
    counterpartyName: supplier,
    counterpartyTaxId: taxId,
    number,
    issueDate: String(row.expenseDate),
    currencyCode: String(row.currencyCode),
    exchangeRate: String(row.__exchangeRate),
    categoryId: (row.__categoryId as string | null) ?? null,
    notes: cellText(row.notes) || null,
    content: billContent(row, supplier ?? number ?? String(row.expenseDate)),
  };
}

/**
 * Saves one row as a bill, paid when it has a payment date, in the caller's
 * transaction. The same row again changes nothing.
 */
export async function writeBill(
  tx: Db,
  orgId: string,
  row: BillRow,
  key: string,
): Promise<"created" | "exists"> {
  const document = await documentOf(tx, orgId, row);
  try {
    const made = await createBill(tx, {
      document,
      paidOn: cellText(row.paymentDate) || undefined,
      importIdempotencyKey: key,
    });
    return made.created ? "created" : "exists";
  } catch (e) {
    // The bill of this row is there, changed since (voided, or unpaid now).
    if (
      e instanceof ReplayedDocumentError ||
      (e instanceof InvalidContentError && e.code === "invalid_status")
    ) {
      return "exists";
    }
    throw e;
  }
}
