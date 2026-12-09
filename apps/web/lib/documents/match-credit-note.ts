import { and, asc, eq, or, sql, type SQL } from "drizzle-orm";
import {
  creditNotes,
  CREDIT_NOTE_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { withinDays } from "./date-window";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import { taxIdSql } from "./tax-id-sql";

const DUPLICATE_WINDOW_DAYS = 7;
const CANDIDATE_LIMIT = 1000;
const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;

/** What an issued credit note record is compared with: the org's credit notes. */
export type CreditNoteMatch =
  | { kind: "none" }
  | {
      kind: "linked";
      creditNoteId: string;
      method: (typeof INBOUND_DOCUMENT_LINK_METHOD)[keyof typeof INBOUND_DOCUMENT_LINK_METHOD];
    }
  | { kind: "possible_duplicate" | "number_conflict"; creditNoteId: string };

const cents = (value: string | null | undefined) =>
  Math.round(Number(value ?? "0") * 100);

/**
 * The totals a credit note may carry for this record: the amount of the
 * document, or that amount less the withheld part (as for invoices).
 */
function acceptedTotals(row: InboundDocument): number[] {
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
function acceptedNumbers(row: InboundDocument): string[] {
  const aa = (row.rawPayloadJson as { invoiceHeader?: { aa?: unknown } })
    ?.invoiceHeader?.aa;
  return [
    row.documentNumberNormalized ?? "",
    typeof aa === "string" ? normalizeDocumentNumber(aa) : "",
  ].filter((n, i, all) => n !== "" && all.indexOf(n) === i);
}

/**
 * Compares an issued credit note record with the credit notes of the same
 * organisation, mirroring `matchIssuedInvoice`:
 * 1. Same number, same tax ID and same total: `linked` (a credit note typed in
 *    or imported by CSV, found again, so no second one is made). A cancelled
 *    credit note is never linked.
 * 2. Same number, another tax ID, total or status: `number_conflict`.
 * 3. Same tax ID and total within 7 days, number missing on either side:
 *    `possible_duplicate`.
 * Nothing is changed. Every query is scoped to `orgId`. No fuzzy matching.
 */
export async function matchIssuedCreditNote(
  orgId: string,
  row: InboundDocument,
  orgCountryCode: string | null | undefined,
): Promise<CreditNoteMatch> {
  const taxId = row.counterpartyTaxId ?? "";
  const numbers = acceptedNumbers(row);
  const filters: SQL[] = [];
  if (taxId) {
    filters.push(
      sql`${taxIdSql(creditNotes.contactVatNumber, orgCountryCode)} = ${taxId}`,
    );
  }
  if (row.documentNumber) {
    filters.push(eq(creditNotes.creditNoteNumber, row.documentNumber));
  }
  if (filters.length === 0) return { kind: "none" };

  const found = await db
    .select({
      id: creditNotes.id,
      creditNoteNumber: creditNotes.creditNoteNumber,
      contactVatNumber: creditNotes.contactVatNumber,
      total: creditNotes.total,
      issueDate: creditNotes.issueDate,
      status: creditNotes.status,
    })
    .from(creditNotes)
    .where(and(eq(creditNotes.orgId, orgId), or(...filters)))
    .orderBy(asc(creditNotes.createdAt))
    .limit(CANDIDATE_LIMIT);

  const totals = acceptedTotals(row);
  const candidates = found.map((c) => ({
    id: c.id,
    number: normalizeDocumentNumber(c.creditNoteNumber ?? ""),
    taxId: normalizeTaxId(c.contactVatNumber ?? "", orgCountryCode),
    totalMatches: totals.includes(cents(c.total)),
    issueDate: c.issueDate,
    cancelled: c.status === CREDIT_NOTE_STATUS.CANCELLED,
  }));
  const sameNumber = (c: (typeof candidates)[number]) =>
    c.number !== "" && numbers.includes(c.number);

  const exact = candidates.find(
    (c) => sameNumber(c) && c.taxId === taxId && c.totalMatches,
  );
  if (exact && !exact.cancelled) {
    return {
      kind: "linked",
      creditNoteId: exact.id,
      method: INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
    };
  }
  const conflict = candidates.find(sameNumber);
  if (conflict) return { kind: "number_conflict", creditNoteId: conflict.id };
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
    ? { kind: "possible_duplicate", creditNoteId: near.id }
    : { kind: "none" };
}
