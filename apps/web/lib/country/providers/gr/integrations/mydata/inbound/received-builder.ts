// Plans the bill for one stored received myDATA document: its supplier contact
// and the record's own amounts. prepareReceived writes no bill; the documents
// engine inserts and links it.

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  contacts,
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  addContactTaxFields,
  lockedContactIdByTaxId,
  organisationCountry,
  taxIdKey,
} from "@/lib/contacts";
import {
  prepareBillOfRow,
  raiseAmountMismatch,
  type DraftPlan,
  type NotDraftableReason,
} from "@/lib/documents";
import { matchSupplier } from "@/lib/expenses";
import { recordPaidOnSpot } from "./document-policy";
import { receivedExpenseExtras } from "./external-totals";
import { fromCents, toCents } from "./money-cents";
import { receivedDocumentInput } from "./received-document-input";
import { purchaseSupplierOf } from "./purchase-record";
import { interpretPurchase, type PurchaseReading } from "./interpret";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { checkLineTotals, groupDetailsByVat } from "./vat-groups";

/** A failure with a short code that is safe to store and show. */
export class BuildError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BuildError";
  }
}

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * The stored payload is the parsed invoice. It was validated when it was
 * fetched; this only guards the shape the builder reads.
 */
export function payloadAsInvoice(raw: unknown): ParsedInvoice {
  const p = raw as Partial<ParsedInvoice> | null;
  if (
    !p ||
    typeof p !== "object" ||
    !Array.isArray(p.invoiceDetails) ||
    p.invoiceDetails.length === 0 ||
    !p.invoiceSummary ||
    !p.invoiceHeader
  ) {
    throw new BuildError("bad_payload");
  }
  return p as ParsedInvoice;
}

/** The supplier contact for a VAT number: an existing one, or one created once. */
async function supplierContactId(
  orgId: string,
  issuer: ParsedInvoice["issuer"],
  name: string | null,
): Promise<string | null> {
  if (!issuer?.vatNumber) return null;
  const match = await matchSupplier(
    db,
    orgId,
    issuer.vatNumber,
    null,
    issuer.country,
  );
  if (match) return match.contactId;

  const key = sha256(
    `${orgId}\nmydata-contact\n${taxIdKey(issuer.vatNumber, issuer.country)}`,
  );
  const orgCountry = await organisationCountry(db, orgId);
  const created = await db.transaction(async (tx) => {
    // A contact made for this tax ID meanwhile (a quick create has no key) is the one to use.
    const sameTaxId = await lockedContactIdByTaxId(
      tx,
      orgId,
      issuer.vatNumber,
      orgCountry,
      issuer.country,
    );
    if (sameTaxId) return { id: sameTaxId };
    const [row] = await tx
      .insert(contacts)
      .values({
        orgId,
        type: "supplier",
        displayName: (name ?? `VAT ${issuer.vatNumber}`).slice(0, 255),
        company: name?.slice(0, 255) ?? null,
        countryCode: issuer.country,
        importIdempotencyKey: key,
      })
      .onConflictDoNothing()
      .returning({ id: contacts.id });
    if (row) {
      await addContactTaxFields(
        tx,
        orgId,
        row.id,
        { vatNumber: issuer.vatNumber.slice(0, 50) },
        issuer.country,
      );
    }
    return row;
  });
  if (created) return created.id;
  const [existing] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(eq(contacts.orgId, orgId), eq(contacts.importIdempotencyKey, key)),
    );
  return existing?.id ?? null;
}

/** How a transmitted purchase is read; null for a received document, booked as sent. */
function purchaseReading(
  row: InboundDocument,
  invoice: ParsedInvoice,
): PurchaseReading | null {
  return row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED
    ? interpretPurchase(invoice)
    : null;
}

/** The supplier named on a line. A purchase row not repaired yet still names the business: use the issuer. */
function supplierLabel(row: InboundDocument): string {
  const supplier = purchaseSupplierOf(row);
  const name = supplier ? supplier.name : row.counterpartyName;
  return (name || row.documentNumber || "myDATA").slice(0, 255);
}

/**
 * Expense lines of a received document, one per VAT group with AADE's VAT.
 * to_cost purchases have tax 0, VAT in the unit price; reverse charge uses
 * expense lines only. Throws BuildError("totals_mismatch") when lines do not
 * match the totals.
 */
export function receivedExpenseLines(
  row: InboundDocument,
  invoice: ParsedInvoice,
) {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  const reading = purchaseReading(row, invoice);
  const groups = groupDetailsByVat(
    reading?.expenseLines ?? invoice.invoiceDetails,
  );
  const toCost = reading !== null && reading.treatment !== "book";
  const extras = receivedExpenseExtras(invoice.invoiceSummary);
  const label = supplierLabel(row);
  const items = [
    ...groups.map((g, i) => ({
      sortOrder: i,
      name: label,
      description: g.rateKnown ? "" : `VAT category ${g.categoryCode}`,
      quantity: "1",
      unitPrice: toCost ? fromCents(toCents(g.net) + toCents(g.vat)) : g.net,
      taxRate: toCost ? "0.00" : g.taxRate,
      taxAmount: toCost ? "0.00" : g.vat,
    })),
    ...(extras.itemAmount
      ? [
          {
            sortOrder: groups.length,
            name: label,
            description: "Fees, stamp duty and other charges",
            quantity: "1",
            unitPrice: extras.itemAmount,
            taxRate: "0.00",
            taxAmount: "0.00",
          },
        ]
      : []),
  ];
  return { items, extras };
}

/**
 * The bill (or supplier credit) of a received document, planned before any
 * write. Returns null when a person must review. Books the document's own VAT,
 * so the link skips the VAT agreement check. Throws BuildError
 * ("totals_mismatch") when line sums differ by over a cent, and
 * ("kept_back_exceeds_total") when more is withheld than the document is worth,
 * and ("vat_without_rate") for VAT on a line with no rate.
 */
export async function prepareReceived(
  orgId: string,
  row: InboundDocument,
  invoice: ParsedInvoice,
): Promise<DraftPlan | null> {
  if (row.reviewReason) return null;
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  const input = receivedDocumentInput(
    invoice,
    purchaseReading(row, invoice),
    supplierLabel(row),
  );
  if (typeof input === "string") throw new BuildError(input);

  const contactId = await supplierContactId(
    orgId,
    invoice.issuer,
    row.counterpartyName,
  );
  const { bill } = await prepareBillOfRow({
    ...row,
    issueDate: row.issueDate ?? invoice.invoiceHeader.issueDate,
  });
  return {
    bill: {
      document: {
        ...bill.document,
        contactId,
        content: input.content,
        internalNotes: input.internalNotes,
      },
      // Not while the amount is in doubt: the card asks a person about it.
      paid:
        !input.mismatch && recordPaidOnSpot(invoice)
          ? { origin: "record" }
          : null,
    },
    trusted: true,
    afterInsert: input.mismatch
      ? async (tx, draft) => {
          await raiseAmountMismatch(tx, orgId, {
            expenseId: null,
            documentId: draft.id,
            inboundDocumentId: row.id,
            documentAmount:
              row.amount ?? invoice.invoiceSummary.totalGrossValue,
            canonicalAmount: draft.total,
            documentVat: row.bookedVat,
            canonicalVat: draft.taxAmount,
            reason: "lines_differ",
          });
        }
      : undefined,
  };
}

/**
 * Plans a stored received record from its own payload, same write as a sync.
 * Unreadable payload or bad totals return refused with the person's reason.
 */
export async function prepareReceivedFromRow(
  row: InboundDocument,
): Promise<DraftPlan | { refused: NotDraftableReason }> {
  try {
    const plan = await prepareReceived(
      row.orgId,
      row,
      payloadAsInvoice(row.rawPayloadJson),
    );
    return plan ?? { refused: "source_review" };
  } catch (err) {
    if (err instanceof BuildError && err.code === "totals_mismatch") {
      return { refused: "credit_totals" };
    }
    if (err instanceof BuildError && err.code === "vat_without_rate") {
      return { refused: "build_vat_without_rate" };
    }
    if (err instanceof BuildError && err.code === "bad_payload") {
      return { refused: "incomplete" };
    }
    throw err;
  }
}
