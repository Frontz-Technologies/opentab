import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import {
  countryIntegrationSubmissions,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { withinDays } from "./date-window";
import { isUuid } from "./ids";
import { SOURCE_RECORD_KIND } from "./types";
import { matchIssuedInvoice } from "./match-invoice";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import { taxIdSql } from "./tax-id-sql";

const DUPLICATE_WINDOW_DAYS = 7;

export type MatchTarget =
  | { type: "expense"; id: string }
  | { type: "invoice"; id: string };

export type CanonicalMatch =
  | { kind: "none" }
  | {
      kind: "linked";
      target: MatchTarget;
      method: (typeof INBOUND_DOCUMENT_LINK_METHOD)[keyof typeof INBOUND_DOCUMENT_LINK_METHOD];
    }
  | { kind: "possible_duplicate"; target: MatchTarget }
  | { kind: "amount_mismatch"; target: MatchTarget }
  | { kind: "number_conflict"; target: MatchTarget };

const cents = (value: string) => Number(value).toFixed(2);

/**
 * Finds the existing expense or invoice a stored source row belongs to,
 * without changing anything. The number is read from the row's
 * `document_number_normalized` column, never from the raw payload.
 * Order, strongest first:
 * 1. MARK equals the submission id of an invoice OpenTab sent (`mark`).
 * 2. Same tax ID, number, total and currency as a received expense
 *    (`vat_number_amount`).
 * 3. Same tax ID and number, different total: `amount_mismatch`, no link.
 * 4. Same tax ID and total, dates within 7 days, number missing on either
 *    side: `possible_duplicate`, no link.
 * 5. An issued (transmitted) record is compared with invoices instead, see
 *    `matchIssuedInvoice`.
 * Anything weaker is `none`. Every query is scoped to `orgId`.
 */
export async function findCanonicalMatch(
  orgId: string,
  inboundDocumentId: string,
): Promise<CanonicalMatch> {
  if (!isUuid(inboundDocumentId)) return { kind: "none" };
  const [record] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
  if (!record) return { kind: "none" };
  // A credit note reverses an invoice; it is never the invoice itself.
  if (record.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) return { kind: "none" };

  const [submission] = await db
    .select({ invoiceId: countryIntegrationSubmissions.invoiceId })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        eq(countryIntegrationSubmissions.externalId, record.externalRef ?? ""),
        isNotNull(countryIntegrationSubmissions.invoiceId),
      ),
    )
    .limit(1);
  if (submission?.invoiceId) {
    return {
      kind: "linked",
      target: { type: "invoice", id: submission.invoiceId },
      method: INBOUND_DOCUMENT_LINK_METHOD.MARK,
    };
  }

  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  // Issued documents are compared with invoices, received ones with expenses.
  if (record.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED) {
    return matchIssuedInvoice(orgId, record, org?.countryCode);
  }
  if (!record.counterpartyTaxId) return { kind: "none" };
  const taxId = normalizeTaxId(record.counterpartyTaxId, org?.countryCode);
  if (!taxId) return { kind: "none" };
  const expenseTaxId = taxIdSql(expenses.contactVatNumber, org?.countryCode);

  const candidates = await db
    .select({
      id: expenses.id,
      expenseDate: expenses.expenseDate,
      total: expenses.total,
      currencyCode: expenses.currencyCode,
      supplierInvoiceNumber: expenses.supplierInvoiceNumber,
    })
    .from(expenses)
    .where(and(eq(expenses.orgId, orgId), sql`${expenseTaxId} = ${taxId}`))
    .orderBy(asc(expenses.createdAt));

  const number = record.documentNumberNormalized ?? "";
  const total = cents(record.amount ?? "0");
  const withNumbers = candidates.map((c) => ({
    ...c,
    number: normalizeDocumentNumber(c.supplierInvoiceNumber ?? ""),
  }));
  const target = (id: string): MatchTarget => ({ type: "expense", id });

  const exact = withNumbers.find(
    (c) =>
      number !== "" &&
      c.number === number &&
      cents(c.total) === total &&
      (!record.currency || c.currencyCode === record.currency),
  );
  if (exact) {
    return {
      kind: "linked",
      target: target(exact.id),
      method: INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
    };
  }

  const sameNumber = withNumbers.find(
    (c) => number !== "" && c.number === number,
  );
  if (sameNumber) {
    return { kind: "amount_mismatch", target: target(sameNumber.id) };
  }

  const nearDuplicate = withNumbers.find(
    (c) =>
      (number === "" || c.number === "") &&
      cents(c.total) === total &&
      (!record.currency || c.currencyCode === record.currency) &&
      record.issueDate !== null &&
      withinDays(c.expenseDate, record.issueDate, DUPLICATE_WINDOW_DAYS),
  );
  if (nearDuplicate) {
    return { kind: "possible_duplicate", target: target(nearDuplicate.id) };
  }

  return { kind: "none" };
}
