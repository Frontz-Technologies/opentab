import { and, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import {
  contacts,
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { companyZone } from "./company-day";
import { db as sharedDb } from "@/lib/db";
import { signedBillTotal } from "./bill-total";
import { isSourceRecordOrigin } from "./expense-source";
import { datedSource, sourceDateSql } from "./source-date";
import { signedAmount } from "./signed-amount";
import type { DocumentRow } from "./types";
import { selectItemsWithFile } from "./item-file";

const OPENTAB = "opentab";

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

export type DocumentKey = { type: DocumentRow["type"]; id: string };

/** Extra conditions for one branch of the UNION, ANDed with its org scope. */
export type BranchFilters = Partial<
  Record<DocumentKey["type"], SQL | undefined>
>;

/**
 * The day each branch of the list counts in: it orders the rows, and search
 * filters and pages by it. A record without a document date counts on its
 * mail's day, else its fetch day. A document always has a date.
 */
export const listDay = (zone: string) => ({
  expense: documents.issueDate,
  invoice: documents.issueDate,
  source: sourceDateSql(zone),
});

/** The zone a record's fetch day is read in. */
export const listZone = (orgId: string, db: Db = sharedDb) =>
  companyZone(db, orgId);

/** Keys of every document passing the filters: one UNION of the tables. Each branch checks orgId. */
export function documentKeys(
  orgId: string,
  filters: BranchFilters,
  zone: string,
  db: Db,
) {
  const fromDocument = (type: "expense" | "invoice", where: SQL | undefined) =>
    db
      .select({
        type: sql<DocumentKey["type"]>`${sql.raw(`'${type}'`)}::text`.as(
          "type",
        ),
        id: sql<string>`${documents.id}`.as("id"),
        sort_date: sql<string | null>`${documents.issueDate}`.as("sort_date"),
        day: sql<string | null>`${documents.issueDate}::text`.as("day"),
      })
      .from(documents)
      .where(where ? and(eq(documents.orgId, orgId), where) : sql`false`);
  return unionAll(
    fromDocument("expense", filters.expense),
    db
      .select({
        type: sql<DocumentKey["type"]>`'source'::text`.as("type"),
        id: sql<string>`${inboxItems.id}`.as("id"),
        sort_date: sql<string | null>`${listDay(zone).source}`.as("sort_date"),
        day: sql<string | null>`${listDay(zone).source}::text`.as("day"),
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
  filters: BranchFilters,
  zone: string,
  db: Db = sharedDb,
): Promise<(DocumentKey & { day: string | null })[]> {
  const rows = await documentKeys(orgId, filters, zone, db)
    .orderBy(sql`sort_date desc nulls last`, sql`"type"`, sql`"id"`)
    .limit(limit);
  return rows.map(({ type, id, day }) => ({ type, id, day }));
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
    dateBasis: "document",
    number: d.number,
    // A document without a name of its own shows its contact's.
    counterparty: d.counterpartyName ?? contactName,
    // A bill shows what its paper states, a supplier credit negative: like an expense.
    amount: type === "expense" ? signedBillTotal(d) : d.payableTotal,
    currency: d.currencyCode,
    fileName: null,
    foundIn: [...(fromApp ? [OPENTAB] : []), ...linked],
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

  const sourcesFor = await linkedSources(orgId, documentIds, db);

  const byKey = new Map<string, DocumentRow>();
  for (const d of documentRows) {
    const row = documentRow(
      d.doc,
      d.contactName,
      sourcesFor.get(d.doc.id) ?? new Set(),
    );
    byKey.set(`${row.type}:${d.doc.id}`, row);
  }
  const zone = await companyZone(db, orgId);
  for (const d of sourceRows) {
    const day = datedSource(d, zone);
    byKey.set(`source:${d.id}`, {
      type: "source",
      id: d.id,
      date: day.date,
      dateBasis: day.basis,
      number: d.documentNumber,
      counterparty: d.counterpartyName,
      amount: signedAmount(d.kind, d.amount),
      currency: d.currency,
      fileName: d.fileName,
      foundIn: [d.source],
    });
  }

  return keys.flatMap((k) => byKey.get(`${k.type}:${k.id}`) ?? []);
}
