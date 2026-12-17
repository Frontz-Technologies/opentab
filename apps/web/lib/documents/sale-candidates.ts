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
  invoices,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { DUPLICATE_DAYS } from "./decide";
import { identityOfSale } from "./identity-sale";
import type { Candidate, DocumentIdentity } from "./reconcile-types";
import { windowOf } from "./sql-window";
import { taxIdSql } from "./tax-id-sql";

/** The digits of a number with leading zeros of each run dropped: "A-001/0002" gives "12". */
export const digitKeySql = (column: AnyColumn): SQL<string> =>
  sql<string>`regexp_replace(regexp_replace(${column}, '(^|[^0-9])0+', '\\1', 'g'), '[^0-9]', '', 'g')`;

/** A number as printed, without separators: "A-B" and "A B" give "AB". */
const printedKeySql = (column: AnyColumn): SQL<string> =>
  sql<string>`upper(regexp_replace(${column}, '[\\s\\-/.]', '', 'g'))`;

interface SaleColumns {
  number: AnyColumn;
  taxId: AnyColumn;
  date: AnyColumn;
}

/**
 * Where an invoice or credit note may be the arriving sale: it carries the
 * same number (by digit runs, or as printed when the number has no digits),
 * or it is the same client within a week (the number is missing on one
 * side). A number with no digits also finds its client's older documents.
 */
function candidateFilter(
  c: SaleColumns,
  id: DocumentIdentity,
  countryCode: string | null,
): SQL | undefined {
  const numbers = [...new Set([id.number, id.bareNumber ?? ""])].filter(
    (n) => n !== "",
  );
  const digits = [
    ...new Set(
      numbers.map((n) => n.replace(/\D/g, "")).filter((d) => d !== ""),
    ),
  ];
  const plain = numbers.filter((n) => !/\d/.test(n));
  const filters: (SQL | undefined)[] = [
    digits.length > 0 ? inArray(digitKeySql(c.number), digits) : undefined,
    plain.length > 0 ? inArray(printedKeySql(c.number), plain) : undefined,
  ];
  if (id.partyTaxId !== "") {
    const range = windowOf(id.issueDate, DUPLICATE_DAYS);
    const sameClient = sql`${taxIdSql(c.taxId, countryCode)} = ${id.partyTaxId}`;
    const noWindow = numbers.length > 0 && digits.length === 0;
    if (noWindow) filters.push(sameClient);
    else if (range) {
      filters.push(
        and(sameClient, sql`${c.date} between ${range.from} and ${range.to}`),
      );
    }
  }
  const found = filters.filter((f) => f !== undefined);
  return found.length > 0 ? or(...found) : undefined;
}

/**
 * The invoices (or credit notes) of the org the arriving sale may be. A
 * cancelled external credit note gave up its number, so it is no candidate.
 * Every query is scoped to `orgId`; there is no row limit.
 */
export async function loadSaleCandidates(
  orgId: string,
  id: DocumentIdentity,
  countryCode: string | null,
): Promise<Candidate[]> {
  if (id.docType === "credit_note") {
    const filter = candidateFilter(
      {
        number: creditNotes.creditNoteNumber,
        taxId: creditNotes.contactVatNumber,
        date: creditNotes.issueDate,
      },
      id,
      countryCode,
    );
    if (!filter) return [];
    const rows = await db
      .select()
      .from(creditNotes)
      .where(
        and(
          eq(creditNotes.orgId, orgId),
          or(
            ne(creditNotes.status, CREDIT_NOTE_STATUS.CANCELLED),
            ne(creditNotes.origin, "external"),
          ),
          filter,
        ),
      )
      .orderBy(asc(creditNotes.createdAt));
    return rows.map((r) => ({
      target: { type: "credit_note", id: r.id },
      identity: identityOfSale(
        "credit_note",
        {
          ...r,
          number: r.creditNoteNumber,
          cancelled: r.status === CREDIT_NOTE_STATUS.CANCELLED,
        },
        countryCode,
      ),
    }));
  }
  const filter = candidateFilter(
    {
      number: invoices.invoiceNumber,
      taxId: invoices.contactVatNumber,
      date: invoices.issueDate,
    },
    id,
    countryCode,
  );
  if (!filter) return [];
  const rows = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), filter))
    .orderBy(asc(invoices.createdAt));
  return rows.map((r) => ({
    target: { type: "invoice", id: r.id },
    identity: identityOfSale(
      "invoice",
      {
        ...r,
        number: r.invoiceNumber,
        cancelled: r.status === INVOICE_STATUS.CANCELLED,
      },
      countryCode,
    ),
  }));
}
