import { and, asc, eq, or, sql, type SQL } from "drizzle-orm";
import {
  invoices,
  INVOICE_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { bookedVatAgrees } from "./booked-vat";
import { withinDays } from "./date-window";
import type { CanonicalMatch } from "./match";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import { taxIdSql } from "./tax-id-sql";

/** What the exact-sale rule reads from an invoice. */
export type SaleInvoice = {
  invoiceNumber: string | null;
  contactVatNumber: string | null;
  total: string;
  taxAmount: string;
  status: number;
};

const DUPLICATE_WINDOW_DAYS = 7;
const CANDIDATE_LIMIT = 1000;
const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;

export const cents = (value: string | null | undefined) =>
  Math.round(Number(value ?? "0") * 100);

/**
 * The totals an existing invoice may carry for this record. The record's
 * amount is what the document cost (net plus VAT, before withholding); an
 * invoice typed in here or imported by CSV may hold the amount after it, so
 * both count. Read defensively: the payload is data from outside.
 */
export function acceptedTotals(row: InboundDocument): number[] {
  const own = cents(row.amount);
  const summary = (
    row.rawPayloadJson as { invoiceSummary?: { totalWithheldAmount?: unknown } }
  )?.invoiceSummary;
  const withheld = summary?.totalWithheldAmount;
  return typeof withheld === "string" &&
    AMOUNT.test(withheld) &&
    cents(withheld) > 0 &&
    cents(withheld) <= own
    ? [own, own - cents(withheld)]
    : [own];
}

/** The printed number, and the bare number (the series is not always part of it). */
export function acceptedNumbers(row: InboundDocument): string[] {
  const aa = (row.rawPayloadJson as { invoiceHeader?: { aa?: unknown } })
    ?.invoiceHeader?.aa;
  return [
    row.documentNumberNormalized ?? "",
    typeof aa === "string" ? normalizeDocumentNumber(aa) : "",
  ].filter((n, i, all) => n !== "" && all.indexOf(n) === i);
}

/**
 * The one rule for "this issued record is that invoice": same number, same
 * client tax ID, an accepted total, a VAT the invoice books, and not cancelled.
 * The match and the check under the invoice lock both use it.
 */
export function isExactSale(
  row: InboundDocument,
  invoice: SaleInvoice,
  orgCountryCode: string | null | undefined,
): boolean {
  const number = normalizeDocumentNumber(invoice.invoiceNumber ?? "");
  return (
    number !== "" &&
    acceptedNumbers(row).includes(number) &&
    normalizeTaxId(invoice.contactVatNumber ?? "", orgCountryCode) ===
      (row.counterpartyTaxId ?? "") &&
    acceptedTotals(row).includes(cents(invoice.total)) &&
    bookedVatAgrees(row, invoice) &&
    invoice.status !== INVOICE_STATUS.CANCELLED
  );
}

/**
 * Compares an issued record with the invoices of the same organisation, in
 * this order:
 * 1. Same number, same tax ID, same total and a VAT the invoice books:
 *    `linked` (`vat_number_amount`). This is how an invoice typed in, imported
 *    by CSV or imported before is found again, so no second invoice is made.
 * 2. Same number, another tax ID, total or VAT: `number_conflict`, no link.
 * 3. Same tax ID and total within 7 days, number missing on either side:
 *    `possible_duplicate`, no link.
 * Nothing is changed. Every query is scoped to `orgId`.
 */
export async function matchIssuedInvoice(
  orgId: string,
  row: InboundDocument,
  orgCountryCode: string | null,
): Promise<CanonicalMatch> {
  const taxId = row.counterpartyTaxId ?? "";
  const numbers = acceptedNumbers(row);
  const filters: SQL[] = [];
  if (taxId) {
    filters.push(
      sql`${taxIdSql(invoices.contactVatNumber, orgCountryCode)} = ${taxId}`,
    );
  }
  if (row.documentNumber) {
    filters.push(eq(invoices.invoiceNumber, row.documentNumber));
  }
  if (filters.length === 0) return { kind: "none" };

  const found = await db
    .select({
      id: invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      contactVatNumber: invoices.contactVatNumber,
      total: invoices.total,
      taxAmount: invoices.taxAmount,
      issueDate: invoices.issueDate,
      status: invoices.status,
    })
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), or(...filters)))
    .orderBy(asc(invoices.createdAt))
    .limit(CANDIDATE_LIMIT);

  const totals = acceptedTotals(row);
  const candidates = found.map((c) => ({
    id: c.id,
    number: normalizeDocumentNumber(c.invoiceNumber ?? ""),
    taxId: normalizeTaxId(c.contactVatNumber ?? "", orgCountryCode),
    totalMatches: totals.includes(cents(c.total)),
    issueDate: c.issueDate,
  }));
  const sameNumber = (c: (typeof candidates)[number]) =>
    c.number !== "" && numbers.includes(c.number);
  const target = (id: string) => ({ type: "invoice" as const, id });

  // A cancelled invoice is not the document sent again under the same number:
  // `isExactSale` refuses it. A live invoice with the same exact match wins; with
  // only a cancelled one, the record is flagged as a number conflict.
  const exact = found.find((i) => isExactSale(row, i, orgCountryCode));
  if (exact) {
    return {
      kind: "linked",
      target: target(exact.id),
      method: INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
      orgCountryCode,
    };
  }
  const conflict = candidates.find(sameNumber);
  if (conflict) {
    return { kind: "number_conflict", target: target(conflict.id) };
  }
  const near = candidates.find(
    (c) =>
      taxId !== "" &&
      c.taxId === taxId &&
      c.totalMatches &&
      (numbers.length === 0 || c.number === "") &&
      row.issueDate !== null &&
      withinDays(c.issueDate, row.issueDate, DUPLICATE_WINDOW_DAYS),
  );
  return near
    ? { kind: "possible_duplicate", target: target(near.id) }
    : { kind: "none" };
}
