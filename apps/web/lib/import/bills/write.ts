import { and, eq, ne, sql } from "drizzle-orm";
import { documents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createBill,
  InvalidContentError,
  Money,
  ReplayedDocumentError,
  type NewDocument,
} from "@/lib/books";
import { contactNameKey, documentTaxIdKey } from "@/lib/documents";
import { matchSupplier } from "@/lib/expenses";
import { lockOrgWork } from "@/lib/tenancy";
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

/**
 * The file's amounts as one stated line. The total is what counts: up to two
 * cents off net plus VAT go to the net, more is refused.
 */
function billContent(row: BillRow, name: string): NewDocument["content"] {
  const total = new Money(String(row.total));
  const vat = new Money(cellText(row.taxAmount) || "0");
  const stated = new Money(cellText(row.subtotal) || total.minus(vat));
  if (stated.plus(vat).minus(total).abs().gt("0.02")) {
    throw new BillRefused("errorTotalDiffers", {
      number: name,
      fileTotal: total.toFixed(2),
      linesTotal: stated.plus(vat).toFixed(2),
    });
  }
  const net = total.minus(vat);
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
 * Whether a bill of the same supplier already carries this number, however it
 * came in. The tax ID decides where both have one, else the name.
 */
async function billIsThere(
  tx: Db,
  orgId: string,
  document: NewDocument,
): Promise<boolean> {
  const { number, counterpartyName, counterpartyTaxId } = document;
  if (!number || !counterpartyName) return false;
  const [org] = await tx
    .select({ country: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const taxKey = (id: string, country?: string | null) =>
    documentTaxIdKey(id, country, org?.country);
  const same = await tx
    .select({
      name: documents.counterpartyName,
      taxId: documents.counterpartyTaxId,
      country: documents.counterpartyCountry,
    })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, "bill"),
        ne(documents.status, "void"),
        sql`lower(${documents.number}) = ${number.toLowerCase()}`,
      ),
    );
  return same.some((bill) =>
    bill.taxId && counterpartyTaxId
      ? taxKey(bill.taxId, bill.country) === taxKey(counterpartyTaxId)
      : contactNameKey(bill.name ?? "") === contactNameKey(counterpartyName),
  );
}

/** A replay of this very row is answered by the books, not refused here. */
async function isReplay(tx: Db, orgId: string, key: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), eq(documents.importIdempotencyKey, key)),
    );
  return !!row;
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
  // The turn mail and sync take, so neither books this invoice meanwhile.
  await lockOrgWork(tx, "documents", orgId);
  const document = await documentOf(tx, orgId, row);
  if (
    !(await isReplay(tx, orgId, key)) &&
    (await billIsThere(tx, orgId, document))
  ) {
    throw new BillRefused("errorBillThere", { number: document.number! });
  }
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
