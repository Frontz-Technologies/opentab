import {
  and,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import {
  documentAttachments,
  documentFlags,
  documentLines,
  documentLineTaxes,
  documents,
  inboundDocuments,
  organisations,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { Kind } from "@/lib/books";
import type { ExceptionPeriod } from "./exceptions";
import type { ExpenseIssueKind } from "./expense-issues";
import { listedKinds } from "./read-kinds";

const qb = new QueryBuilder();

/**
 * The purchase documents the old `expense` table held: bills and supplier
 * credits that are booked (a void one is a deleted expense) and not deleted.
 * Undefined when no purchase kind is enabled, so the caller skips the query.
 */
export function bookedPurchases(
  orgId: string,
  kinds?: readonly Kind[],
  period?: ExceptionPeriod,
): SQL | undefined {
  const listed = listedKinds("expense", kinds);
  if (listed.length === 0) return undefined;
  return and(
    eq(documents.orgId, orgId),
    isNull(documents.deletedAt),
    inArray(documents.kind, listed),
    ne(documents.status, "void"),
    period?.from ? gte(documents.issueDate, period.from) : undefined,
    period?.to ? lte(documents.issueDate, period.to) : undefined,
  ) as SQL;
}

/** An external invoice that was not issued here: the sale side of "missing PDF". */
function externalInvoices(
  orgId: string,
  kinds?: readonly Kind[],
  period?: ExceptionPeriod,
): SQL | undefined {
  if (listedKinds("invoice", kinds).length === 0) return undefined;
  return and(
    eq(documents.orgId, orgId),
    isNull(documents.deletedAt),
    eq(documents.kind, "invoice"),
    eq(documents.issuer, "external"),
    // Imported invoices arrive in bulk from a CSV and never carry their files:
    // making them to-dos would flood the list with hundreds of items. The
    // accountant package still lists them as without a file.
    ne(documents.origin, "import"),
    period?.from ? gte(documents.issueDate, period.from) : undefined,
    period?.to ? lte(documents.issueDate, period.to) : undefined,
  ) as SQL;
}

/** No file attached: the same rule as the old receipt check, on the new attachment table. */
function withoutFile(orgId: string): SQL {
  return notExists(
    qb
      .select({ one: sql`1` })
      .from(documentAttachments)
      .where(
        and(
          eq(documentAttachments.orgId, orgId),
          eq(documentAttachments.documentId, documents.id),
        ),
      ),
  );
}

/** The missing-VAT rule of `missingVatCondition`, on lines, line taxes, flags and records of `document`. */
function missingVat(orgId: string): SQL {
  return and(
    notExists(
      qb
        .select({ one: sql`1` })
        .from(documentFlags)
        .where(
          and(
            eq(documentFlags.orgId, orgId),
            eq(documentFlags.documentId, documents.id),
            eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
          ),
        ),
    ),
    exists(
      qb
        .select({ one: sql`1` })
        .from(documentLines)
        .where(
          and(
            eq(documentLines.orgId, orgId),
            eq(documentLines.documentId, documents.id),
          ),
        ),
    ),
    notExists(
      qb
        .select({ one: sql`1` })
        .from(documentLineTaxes)
        .where(
          and(
            eq(documentLineTaxes.orgId, orgId),
            eq(documentLineTaxes.documentId, documents.id),
            eq(documentLineTaxes.taxType, "vat"),
            sql`${documentLineTaxes.rate} <> 0`,
          ),
        ),
    ),
    // A supplier from another country charges no domestic VAT; unknown counts as domestic.
    sql`not coalesce(nullif(lower(${documents.counterpartyCountry}), '') <> (select nullif(lower(${organisations.countryCode}), '') from ${organisations} where ${organisations.id} = ${orgId}), false)`,
    notExists(
      qb
        .select({ one: sql`1` })
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.orgId, orgId),
            eq(inboundDocuments.documentId, documents.id),
            inArray(inboundDocuments.source, [
              INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
              INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
            ]),
            sql`round(${inboundDocuments.bookedVat} * 100) = 0`,
          ),
        ),
    ),
  ) as SQL;
}

/** One condition per fix on `document`, mirroring `issueConditions` of the old expenses. */
export function documentIssueConditions(
  orgId: string,
): Record<ExpenseIssueKind, SQL> {
  return {
    receipt: withoutFile(orgId),
    category: isNull(documents.categoryId),
    vat: missingVat(orgId),
  };
}

export type IssueRow = { id: string; date: string; received: boolean };
export type DocumentIssues = {
  receipt: IssueRow[];
  category: IssueRow[];
  vat: IssueRow[];
  externalPdf: IssueRow[];
};

/** Received = it arrived by an integration or the mailbox, as `isSourceRecordExpense`. */
export const arrivedSql = sql<boolean>`${documents.origin} in ('integration', 'mailbox')`;

/** Newest first, then id: the order of every to-do group. */
const newestFirstSql = [
  sql`${documents.issueDate} desc nulls last`,
  sql`${documents.id} asc`,
];

/** Document rows for the expense-side and sale-side to-dos, one list per check. */
export async function documentIssueRows(
  db: Db,
  orgId: string,
  period: ExceptionPeriod | undefined,
  kinds: readonly Kind[] | undefined,
): Promise<DocumentIssues> {
  const purchases = bookedPurchases(orgId, kinds, period);
  const sales = externalInvoices(orgId, kinds, period);
  const pick = (where: SQL | undefined, extra: SQL) =>
    where
      ? db
          .select({
            id: documents.id,
            date: documents.issueDate,
            received: arrivedSql,
          })
          .from(documents)
          .where(and(where, extra))
          .orderBy(...newestFirstSql)
      : Promise.resolve([] as IssueRow[]);
  const c = documentIssueConditions(orgId);
  const [receipt, category, vat, externalPdf] = await Promise.all([
    pick(purchases, c.receipt),
    pick(purchases, c.category),
    pick(purchases, c.vat),
    pick(sales, c.receipt),
  ]);
  return { receipt, category, vat, externalPdf };
}
