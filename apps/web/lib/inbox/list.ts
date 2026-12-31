import { and, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import {
  contacts,
  documentAttachments,
  documents,
  inboxItems,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { deriveBadges } from "./badges";
import { signedBillTotal } from "./bill-total";
import { isSourceRecordOrigin } from "./expense-source";
import {
  documentConditions,
  sourceConditions,
  type DocumentFilters,
} from "./list-filters";
import { effectiveSourceDate, sourceDateSql } from "./source-date";
import { signedAmount } from "./signed-amount";
import type { DocumentRow } from "./types";
import { selectItemsWithFile } from "./item-file";

const OPENTAB = "opentab";
const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

/**
 * The contact of a document row: the same organisation, the same id. List and
 * search follow this one rule, as books' search does.
 */
export const documentContact = and(
  eq(contacts.orgId, documents.orgId),
  eq(contacts.id, documents.contactId),
);

/** Maps a document id to the sources of its non-ignored links. */
async function linkedSources(
  orgId: string,
  documentIds: string[],
  db: Db,
): Promise<Map<string, Set<string>>> {
  const sourcesFor = new Map<string, Set<string>>();
  if (documentIds.length === 0) return sourcesFor;

  const rows = await db
    .select({
      documentId: inboxItems.documentId,
      source: inboxItems.source,
    })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        ne(inboxItems.status, INBOX_ITEM_STATUS.IGNORED),
        inArray(inboxItems.documentId, documentIds),
      ),
    );
  for (const row of rows) {
    const id = row.documentId;
    if (!id) continue;
    sourcesFor.set(id, (sourcesFor.get(id) ?? new Set()).add(row.source));
  }
  return sourcesFor;
}

const wholeNumber = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0
    ? value
    : fallback;

export type DocumentKey = { type: DocumentRow["type"]; id: string };

/** Extra conditions for one branch of the UNION, ANDed with its org scope. */
export type BranchFilters = Partial<
  Record<DocumentKey["type"], SQL | undefined>
>;

/** The list filters as extra conditions for each branch of the UNION. */
export function branchFilters(
  orgId: string,
  filters: DocumentFilters,
): BranchFilters {
  return {
    expense: documentConditions(orgId, "expense", filters),
    invoice: documentConditions(orgId, "invoice", filters),
    source: sourceConditions(orgId, filters),
  };
}

/**
 * The day each branch of the list counts in: it orders the rows, and search
 * filters and pages by it. A record without a document date counts on its
 * mail's day, else its fetch day. A document always has a date.
 */
export const listDay = {
  expense: documents.issueDate,
  invoice: documents.issueDate,
  source: sourceDateSql,
};

/**
 * Keys of every document passing the filters: one UNION of the tables, so
 * a page and the total count read the same rows. Each branch checks orgId.
 */
export function documentKeys(
  orgId: string,
  filters: BranchFilters,
  db: Db = sharedDb,
) {
  const fromDocument = (type: "expense" | "invoice", where: SQL | undefined) =>
    db
      .select({
        type: sql<DocumentKey["type"]>`${sql.raw(`'${type}'`)}::text`.as(
          "type",
        ),
        id: sql<string>`${documents.id}`.as("id"),
        sort_date: sql<string | null>`${listDay[type]}`.as("sort_date"),
        day: sql<string | null>`${listDay[type]}::text`.as("day"),
      })
      .from(documents)
      .where(where ? and(eq(documents.orgId, orgId), where) : sql`false`);
  return unionAll(
    fromDocument("expense", filters.expense),
    db
      .select({
        type: sql<DocumentKey["type"]>`'source'::text`.as("type"),
        id: sql<string>`${inboxItems.id}`.as("id"),
        sort_date: sql<string | null>`${listDay.source}`.as("sort_date"),
        day: sql<string | null>`${listDay.source}::text`.as("day"),
      })
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
          filters.source,
        ),
      ),
    fromDocument("invoice", filters.invoice),
  );
}

/**
 * One page of ids in the list's stable order: date descending (no date last),
 * then type, then id. The database sorts and cuts, so each row appears once.
 */
export async function pageKeys(
  orgId: string,
  limit: number,
  offset: number,
  filters: BranchFilters = {},
  db: Db = sharedDb,
): Promise<(DocumentKey & { day: string | null })[]> {
  const rows = await documentKeys(orgId, filters, db)
    .orderBy(sql`sort_date desc nulls last`, sql`"type"`, sql`"id"`)
    .limit(limit)
    .offset(offset);
  return rows.map(({ type, id, day }) => ({ type, id, day }));
}

/** How many documents pass the filters, counted over the same UNION as the list. */
export async function countDocuments(
  orgId: string,
  filters: DocumentFilters = {},
  db: Db = sharedDb,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(
      documentKeys(orgId, branchFilters(orgId, filters), db).as(
        "document_keys",
      ),
    );
  return row?.total ?? 0;
}

/** Ids of documents that have a file the user added, not one from a source row. */
async function withManualAttachment(
  documentIds: string[],
  db: Db,
): Promise<Set<string>> {
  if (documentIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ id: documentAttachments.documentId })
    .from(documentAttachments)
    .where(
      and(
        inArray(documentAttachments.documentId, documentIds),
        eq(documentAttachments.provenance, "manual"),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * One deduplicated, newest-first page of the org's documents. A document
 * appears once; `foundIn` lists opentab unless created from a source
 * record, plus each non-ignored linked source. The order is total, so
 * consecutive pages never repeat or skip a row.
 */
export async function listDocuments(
  orgId: string,
  options: { limit?: number; offset?: number } & DocumentFilters = {},
  db: Db = sharedDb,
): Promise<DocumentRow[]> {
  const limit = Math.min(
    wholeNumber(options.limit, DEFAULT_PAGE_SIZE),
    MAX_PAGE_SIZE,
  );
  const offset = wholeNumber(options.offset, 0);
  const keys =
    limit === 0
      ? []
      : await pageKeys(
          orgId,
          limit,
          offset,
          branchFilters(orgId, {
            direction: options.direction,
            period: options.period,
          }),
          db,
        );
  return documentsForKeys(orgId, keys, db);
}

async function loadDocuments(db: Db, orgId: string, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select({ doc: documents, contactName: contacts.displayName })
    .from(documents)
    .leftJoin(contacts, documentContact)
    .where(and(eq(documents.orgId, orgId), inArray(documents.id, ids)));
}

/** A `document` row as the list shows it: an invoice, or an expense for a bill or supplier credit. */
function documentRow(
  d: typeof documents.$inferSelect,
  contactName: string | null,
  linked: Set<string>,
  uploaded: Set<string>,
): DocumentRow {
  const type = d.kind === "invoice" ? "invoice" : "expense";
  const fromApp =
    type === "invoice"
      ? d.issuer !== "external"
      : !isSourceRecordOrigin(d.origin);
  return {
    type,
    id: d.id,
    date: d.issueDate,
    number: d.number,
    // A document without a name of its own shows its contact's.
    counterparty: d.counterpartyName ?? contactName,
    // A bill shows what its paper states, a supplier credit negative: like an expense.
    amount: type === "expense" ? signedBillTotal(d) : d.payableTotal,
    currency: d.currencyCode,
    fileName: null,
    foundIn: [...(fromApp ? [OPENTAB] : []), ...linked],
    badges: deriveBadges({
      type,
      expenseOrigin: type === "expense" ? d.origin : undefined,
      invoiceIssuer: type === "invoice" ? d.issuer : undefined,
      linkedSources: linked,
      hasManualAttachment: uploaded.has(d.id),
    }),
  };
}

/** Loads the rows of one page of keys, in the order of the keys. */
export async function documentsForKeys(
  orgId: string,
  keys: DocumentKey[],
  db: Db = sharedDb,
): Promise<DocumentRow[]> {
  const idsOf = (type: DocumentKey["type"]) =>
    keys.filter((k) => k.type === type).map((k) => k.id);
  const sourceIds = idsOf("source");
  const documentIds = [...idsOf("expense"), ...idsOf("invoice")];

  const [sourceRows, documentRows] = await Promise.all([
    sourceIds.length
      ? selectItemsWithFile(db).where(
          and(eq(inboxItems.orgId, orgId), inArray(inboxItems.id, sourceIds)),
        )
      : [],
    loadDocuments(db, orgId, documentIds),
  ]);

  const [sourcesFor, uploaded] = await Promise.all([
    linkedSources(orgId, documentIds, db),
    withManualAttachment(documentIds, db),
  ]);

  const byKey = new Map<string, DocumentRow>();
  for (const d of documentRows) {
    const row = documentRow(
      d.doc,
      d.contactName,
      sourcesFor.get(d.doc.id) ?? new Set(),
      uploaded,
    );
    byKey.set(`${row.type}:${d.doc.id}`, row);
  }
  for (const d of sourceRows) {
    byKey.set(`source:${d.id}`, {
      type: "source",
      id: d.id,
      date:
        d.source === INBOX_ITEM_SOURCE.MAILBOX
          ? effectiveSourceDate(d)
          : d.issueDate,
      number: d.documentNumber,
      counterparty: d.counterpartyName,
      amount: signedAmount(d.kind, d.amount),
      currency: d.currency,
      fileName: d.fileName,
      foundIn: [d.source],
      badges: deriveBadges({ type: "source", linkedSources: [d.source] }),
    });
  }

  return keys.flatMap((k) => byKey.get(`${k.type}:${k.id}`) ?? []);
}
