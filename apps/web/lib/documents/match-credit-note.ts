import {
  and,
  asc,
  eq,
  inArray,
  ne,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import {
  creditNotes,
  CREDIT_NOTE_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { withinDays } from "./date-window";
import { acceptedNumbers, acceptedTotals, cents } from "./match-invoice";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import { taxIdSql } from "./tax-id-sql";

const DUPLICATE_WINDOW_DAYS = 7;

/** The digits of a number with leading zeros of each run dropped: "A-001/0002" gives "12". */
const digitKeySql = (column: AnyColumn): SQL<string> =>
  sql<string>`regexp_replace(regexp_replace(${column}, '(^|[^0-9])0+', '\\1', 'g'), '[^0-9]', '', 'g')`;
const CANDIDATE_LIMIT = 1000;

/** Result of `matchIssuedCreditNote`: a link, a reason for a person to decide, or none. */
export type CreditNoteMatch =
  | { kind: "none" }
  | {
      kind: "linked";
      creditNoteId: string;
      method: (typeof INBOUND_DOCUMENT_LINK_METHOD)[keyof typeof INBOUND_DOCUMENT_LINK_METHOD];
    }
  | { kind: "possible_duplicate" | "number_conflict"; creditNoteId: string };

/**
 * Compares an issued credit note record with the org's credit notes, as
 * `matchIssuedInvoice` does for invoices, except that a cancelled copy from
 * the tax authority is skipped: same number, tax ID and total is
 * `linked` (never a cancelled note); same number otherwise is
 * `number_conflict`; same tax ID and total within 7 days with a number missing
 * is `possible_duplicate`. Changes nothing; no fuzzy matching.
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
  // Same number however it is written ("A-0001", "A 0001"): compare the digit
  // runs here and the full normalised number below.
  const digits = [
    ...new Set(
      numbers.map((n) => n.replace(/\D/g, "")).filter((d) => d !== ""),
    ),
  ];
  if (digits.length > 0) {
    filters.push(inArray(digitKeySql(creditNotes.creditNoteNumber), digits));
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
    .where(
      and(
        eq(creditNotes.orgId, orgId),
        // A cancelled copy from the tax authority is neither a match nor a conflict.
        or(
          ne(creditNotes.status, CREDIT_NOTE_STATUS.CANCELLED),
          ne(creditNotes.origin, "external"),
        ),
        or(...filters),
      ),
    )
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
