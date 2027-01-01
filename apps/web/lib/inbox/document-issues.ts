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
  or,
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
  inboxItems,
  organisations,
  DOCUMENT_FLAG_KIND,
  INBOX_ITEM_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PURCHASE_KINDS } from "@/lib/books";
import type { ExceptionPeriod } from "./exceptions";
import type { ExpenseIssueFilter } from "./expense-issues";
import { SOURCE_RECORD_ORIGINS } from "./expense-source";

const qb = new QueryBuilder();

/**
 * The purchase documents that count as expenses: bills and supplier credits
 * that are booked (not void) and not deleted.
 */
export function bookedPurchases(orgId: string, period?: ExceptionPeriod): SQL {
  return and(
    eq(documents.orgId, orgId),
    isNull(documents.deletedAt),
    inArray(documents.kind, [...PURCHASE_KINDS]),
    ne(documents.status, "void"),
    period?.from ? gte(documents.issueDate, period.from) : undefined,
    period?.to ? lte(documents.issueDate, period.to) : undefined,
  ) as SQL;
}

/** An external invoice that was not issued here: the sale side of "missing PDF". */
function externalInvoices(orgId: string, period?: ExceptionPeriod): SQL {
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

/** No file attached to the document. */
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
export function missingVat(
  orgId: string,
  /** Also match a document already confirmed, so a second confirm stays idempotent. */
  options: { includeConfirmed?: boolean } = {},
): SQL {
  const confirmed = qb
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.documentId, documents.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    );
  return and(
    options.includeConfirmed ? sql`true` : notExists(confirmed),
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
        .from(inboxItems)
        .where(
          and(
            eq(inboxItems.orgId, orgId),
            eq(inboxItems.documentId, documents.id),
            inArray(inboxItems.source, [
              INBOX_ITEM_SOURCE.MYDATA_RECEIVED,
              INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
            ]),
            sql`round(${inboxItems.bookedVat} * 100) = 0`,
          ),
        ),
    ),
  ) as SQL;
}

/** One condition per fix on `document`, and `any` of them; the rules of exceptions.ts. */
export function documentIssueConditions(
  orgId: string,
): Record<ExpenseIssueFilter, SQL> {
  const receipt = withoutFile(orgId);
  const category = isNull(documents.categoryId);
  const vat = missingVat(orgId);
  return { receipt, category, vat, any: or(receipt, category, vat) as SQL };
}

export type IssueRow = {
  id: string;
  date: string;
  received: boolean;
  kind: string;
};
export type DocumentIssues = {
  receipt: IssueRow[];
  category: IssueRow[];
  vat: IssueRow[];
  externalPdf: IssueRow[];
};

/** Received = it arrived by an integration or the mailbox. */
export const arrivedSql = sql<boolean>`${inArray(documents.origin, SOURCE_RECORD_ORIGINS)}`;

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
): Promise<DocumentIssues> {
  const purchases = bookedPurchases(orgId, period);
  const sales = externalInvoices(orgId, period);
  const pick = (where: SQL, extra: SQL): Promise<IssueRow[]> =>
    db
      .select({
        id: documents.id,
        date: documents.issueDate,
        received: arrivedSql,
        kind: documents.kind,
      })
      .from(documents)
      .where(and(where, extra))
      .orderBy(...newestFirstSql);
  const c = documentIssueConditions(orgId);
  const [receipt, category, vat, externalPdf] = await Promise.all([
    pick(purchases, c.receipt),
    pick(purchases, c.category),
    pick(purchases, c.vat),
    pick(sales, c.receipt),
  ]);
  return { receipt, category, vat, externalPdf };
}
