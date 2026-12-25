import { taxIdText } from "@/lib/contacts";
// Builds an external invoice from a stored issued myDATA document. Keeps AADE's
// series and number, never the app's own sequence. Nothing here submits,
// numbers, sends or cancels.

import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
  countryIntegrationSubmissions,
  documents,
  INBOUND_DOCUMENT_LINK_METHOD,
  INVOICE_STATUS,
  invoiceItems,
  invoices,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  linkDocumentToInvoice,
  normalizeDocumentNumber,
} from "@/lib/documents";
import { clientContactFor } from "./contacts";
import { documentPolicy, paidByCashOrCard } from "./document-policy";
import { computeExternalTotals, externalExtrasNote } from "./external-totals";
import { fromCents, toCents, ZERO } from "./money-cents";
import {
  createDocumentOnce,
  DocumentConflictError,
  PeriodClosedError,
  recordPayment,
} from "@/lib/books";
import { saleDocumentInput } from "./sale-document-input";
import type { Db } from "@opentab/db";
import { BuildError } from "./received-builder";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { checkLineTotals, groupDetailsByVat } from "./vat-groups";

/** Days from the issue date to the due date: AADE has none. */
const DUE_DAYS = 30;

/** One key per organisation, source and MARK. */
export function invoiceIdempotencyKey(
  orgId: string,
  source: string,
  mark: string,
  label = "mydata-invoice",
): string {
  return createHash("sha256")
    .update(`${orgId}\n${label}\n${source}\n${mark}`)
    .digest("hex");
}

export const plusDays = (isoDate: string, days: number) =>
  new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

export function addressOf(party: ParsedInvoice["counterpart"]): string | null {
  const a = party?.address;
  if (!a) return null;
  const lines = [
    [a.street, a.number].filter(Boolean).join(" "),
    [a.postalCode, a.city].filter(Boolean).join(" "),
  ].filter((l) => l !== "");
  return lines.length > 0 ? lines.join("\n") : null;
}

/** AADE amounts are euro; an organisation on another base would mix units. */
export async function assertEuroOrganisation(orgId: string): Promise<void> {
  const [org] = await db
    .select({ currency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if ((org?.currency ?? "EUR") !== "EUR") {
    throw new BuildError("org_currency_not_eur");
  }
}

export function notesOf(
  invoice: ParsedInvoice,
  totals: ReturnType<typeof computeExternalTotals>,
): string {
  const parts = [`myDATA MARK ${invoice.mark}`];
  const note = externalExtrasNote(
    totals.extras,
    invoice.invoiceSummary.totalWithheldAmount,
  );
  if (note) parts.push(note);
  return parts.join("\n");
}

/** One item per VAT rate. */
export function itemsOf(invoice: ParsedInvoice, label: string) {
  return groupDetailsByVat(invoice.invoiceDetails).map((g) => ({
    name: label,
    description: g.rateKnown ? null : `VAT category ${g.categoryCode}`,
    unitPrice: g.net,
    taxRate: g.taxRate,
    taxAmount: g.vat,
    lineTotal: fromCents(toCents(g.net) + toCents(g.vat)),
  }));
}

/** Retail receipts and cash or card sales are paid on the spot. */
export function isPaidOnSpot(invoice: ParsedInvoice): boolean {
  return (
    documentPolicy(invoice.invoiceHeader.invoiceType, "issued").paidOnSpot ||
    paidByCashOrCard((invoice.paymentMethods ?? []).map((p) => p.type))
  );
}

/**
 * Builds the external invoice and links the source row; the caller already
 * checked it is an income type, unmatched and not cancelled. Amounts in cents
 * from the document: total = net + AADE VAT; fees and stamp duty go to the
 * notes. amountPaid is the withheld part the client pays the tax office, so
 * balance is what the client still owes. Paid on the spot is PAID, else SENT.
 * Non-euro documents never get here. Throws BuildError totals_mismatch (sums
 * off by over a cent), number_conflict (number taken meanwhile),
 * org_currency_not_eur.
 */
export async function buildExternalInvoice(
  orgId: string,
  row: InboundDocument,
  invoice: ParsedInvoice,
): Promise<{ invoiceId: string }> {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  await assertEuroOrganisation(orgId);

  const header = invoice.invoiceHeader;
  const totals = computeExternalTotals(invoice.invoiceSummary);
  const items = itemsOf(
    invoice,
    (row.documentNumber || "myDATA").slice(0, 255),
  );
  const contact = await clientContactFor(
    orgId,
    invoice.counterpart,
    row.counterpartyName,
  );
  const paid = isPaidOnSpot(invoice);
  const status = invoice.cancelledByMark
    ? INVOICE_STATUS.CANCELLED
    : paid
      ? INVOICE_STATUS.PAID
      : INVOICE_STATUS.SENT;
  const issued = new Date(`${header.issueDate}T00:00:00Z`);
  const key = invoiceIdempotencyKey(orgId, row.source, row.externalRef ?? "");

  return db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        status,
        invoiceNumber: row.documentNumber?.slice(0, 50) || null,
        issueDate: header.issueDate,
        dueDate: plusDays(header.issueDate, DUE_DAYS),
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: totals.subtotal,
        taxAmount: totals.taxAmount,
        total: totals.total,
        amountPaid: paid ? totals.total : totals.amountPaid,
        balance: paid ? "0.00" : totals.balance,
        usesInclusiveTax: false,
        contactName:
          (row.counterpartyName ?? "").slice(0, 255) || contact.displayName,
        contactVatNumber: invoice.counterpart
          ? taxIdText(
              invoice.counterpart.vatNumber,
              invoice.counterpart.country,
              "GR",
            ).slice(0, 50)
          : contact.vatNumber,
        contactAddress: addressOf(invoice.counterpart),
        internalNotes: notesOf(invoice, totals),
        sentAt: issued,
        paidAt: paid ? issued : null,
        importIdempotencyKey: key,
        origin: "external",
      })
      .onConflictDoNothing()
      .returning({ id: invoices.id });

    let invoiceId = inserted?.id;
    if (inserted) {
      await tx.insert(invoiceItems).values(
        items.map((item, i) => ({
          invoiceId: inserted.id,
          sortOrder: i,
          quantity: "1",
          ...item,
        })),
      );
    } else {
      // Either this MARK was built before, or another invoice has the number.
      const [existing] = await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(
          and(
            eq(invoices.orgId, orgId),
            eq(invoices.importIdempotencyKey, key),
          ),
        );
      if (!existing) throw new BuildError("number_conflict");
      invoiceId = existing.id;
    }
    const linked = await linkDocumentToInvoice(
      tx,
      orgId,
      row.id,
      invoiceId!,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
    );
    if (linked !== "linked") throw new BuildError("link_failed");
    return { invoiceId: invoiceId! };
  });
}

/** The refusals of the books that mean this row cannot be built now, as codes of the sync. */
export function buildErrorOf(e: unknown): unknown {
  if (e instanceof PeriodClosedError) return new BuildError("period_closed");
  if (e instanceof DocumentConflictError) {
    if (e.code === "duplicate") return new BuildError("number_conflict");
    return new BuildError(
      /vat_(exempt|o)$/.test(e.constraint ?? "")
        ? "exemption_reason_required"
        : "document_refused",
    );
  }
  return e;
}
