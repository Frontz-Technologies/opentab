import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import {
  creditNotes,
  CREDIT_NOTE_STATUS,
  documents,
  invoices,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { Kind } from "@/lib/books";
import { DUPLICATE_DAYS } from "./decide";
import { identityOfSale } from "./identity-sale";
import type { Candidate, DocumentIdentity } from "./reconcile-types";
import { DOCUMENT_READ_KINDS } from "./read-kinds";
import { windowOf } from "./sql-window";
import { documentTaxIdKeySql } from "./tax-id-key";
import { taxIdSql } from "./tax-id-sql";

/** The digits of a number with leading zeros of each run dropped: "A-001/0002" gives "12". */
const digitKeySql = (column: AnyColumn): SQL<string> =>
  sql<string>`regexp_replace(regexp_replace(${column}, '(^|[^0-9])0+', '\\1', 'g'), '[^0-9]', '', 'g')`;

interface SaleColumns {
  number: AnyColumn;
  taxId: AnyColumn;
  /** Rows of `document` state the client's country apart from the number. */
  country?: AnyColumn;
  date: AnyColumn;
}

/**
 * Same number by digit runs, or same client within a week (number missing). A
 * number with no digits also matches its client's older documents.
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
    // Normalising (Greek letters, zeros) cannot be done in SQL: a number with no
    // digit besides zeros is compared by the decision itself.
    plain.length > 0 ? sql`${c.number} !~ '[1-9]'` : undefined,
  ];
  if (id.partyTaxId !== "") {
    const range = windowOf(id.issueDate, DUPLICATE_DAYS);
    const key = c.country
      ? documentTaxIdKeySql(c.taxId, c.country, countryCode)
      : taxIdSql(c.taxId, countryCode);
    const sameClient = sql`${key} = ${id.partyTaxId}`;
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

/** The invoices or credit notes of `document` the arriving sale may be; none for a kind not read from there. */
async function loadDocumentCandidates(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  countryCode: string | null,
  documentKinds: readonly Kind[],
): Promise<Candidate[]> {
  const kind = id.docType === "credit_note" ? "credit_note" : "invoice";
  if (!documentKinds.includes(kind)) return [];
  const filter = candidateFilter(
    {
      number: documents.number,
      taxId: documents.counterpartyTaxId,
      country: documents.counterpartyCountry,
      date: documents.issueDate,
    },
    id,
    countryCode,
  );
  if (!filter) return [];
  const rows = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, kind),
        isNull(documents.deletedAt),
        kind === "credit_note"
          ? or(ne(documents.status, "void"), ne(documents.issuer, "external"))
          : undefined,
        filter,
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  return rows.map((r) => ({
    target: { type: kind, id: r.id, document: true as const },
    identity: identityOfSale(
      kind,
      {
        number: r.number,
        contactVatNumber: r.counterpartyTaxId,
        contactCountry: r.counterpartyCountry,
        contactName: r.counterpartyName,
        issueDate: r.issueDate,
        currencyCode: r.currencyCode,
        total: r.taxInclusiveTotal,
        taxAmount: r.vatTotal,
        cancelled: r.status === "void",
      },
      countryCode,
    ),
  }));
}

/**
 * Invoices or credit notes of the org the arriving sale may be. A cancelled
 * external credit note gave up its number, so it is no candidate. Every query is scoped to orgId; there is no row
 * limit. For kinds in `documentKinds`, rows of `document` follow the old ones.
 */
export async function loadSaleCandidates(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  countryCode: string | null,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<Candidate[]> {
  const old = await loadOldSaleCandidates(db, orgId, id, countryCode);
  if (documentKinds.length === 0) return old;
  return [
    ...old,
    ...(await loadDocumentCandidates(
      db,
      orgId,
      id,
      countryCode,
      documentKinds,
    )),
  ];
}

/** Candidates from the `invoice` and `credit_note` tables. */
async function loadOldSaleCandidates(
  db: Db,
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
