import { and, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import {
  contacts,
  documentAttachments,
  documents,
  expenseAttachments,
  expenses,
  inboundDocuments,
  invoiceAttachments,
  invoices,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  EXPENSE_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { deriveBadges } from "./badges";
import { signedBillTotal } from "./bill-total";
import { isSourceRecordExpense } from "./expense-source";
import {
  documentConditions,
  expenseConditions,
  invoiceConditions,
  sourceConditions,
  type DocumentFilters,
} from "./list-filters";
import { effectiveSourceDate, sourceDateSql } from "./source-date";
import { signedAmount } from "./signed-amount";
import type { DocumentRow } from "./types";
import { DOCUMENT_READ_KINDS } from "./read-kinds";
import type { Kind } from "@/lib/books";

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

/** Maps an expense or invoice id to the sources of its non-ignored links. */
async function linkedSources(
  orgId: string,
  expenseIds: string[],
  invoiceIds: string[],
  db: Db,
  documentIds: string[] = [],
): Promise<Map<string, Set<string>>> {
  const links = [
    ...(expenseIds.length
      ? [inArray(inboundDocuments.matchedExpenseId, expenseIds)]
      : []),
    ...(invoiceIds.length
      ? [inArray(inboundDocuments.matchedInvoiceId, invoiceIds)]
      : []),
    ...(documentIds.length
      ? [inArray(inboundDocuments.documentId, documentIds)]
      : []),
  ];
  const sourcesFor = new Map<string, Set<string>>();
  if (links.length === 0) return sourcesFor;

  const rows = await db
    .select({
      expenseId: inboundDocuments.matchedExpenseId,
      invoiceId: inboundDocuments.matchedInvoiceId,
      documentId: inboundDocuments.documentId,
      source: inboundDocuments.source,
    })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        ne(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        or(...links),
      ),
    );
  for (const row of rows) {
    const id = row.expenseId ?? row.invoiceId ?? row.documentId;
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
  Record<
    DocumentKey["type"] | "documentExpense" | "documentInvoice",
    SQL | undefined
  >
>;

/** The list filters as extra conditions for each branch of the UNION. */
export function branchFilters(
  orgId: string,
  filters: DocumentFilters,
): BranchFilters {
  return {
    documentExpense: documentConditions(orgId, "expense", filters),
    documentInvoice: documentConditions(orgId, "invoice", filters),
    expense: expenseConditions(orgId, filters),
    invoice: invoiceConditions(orgId, filters),
    source: sourceConditions(orgId, filters),
  };
}

/**
 * Keys of every document passing the filters: one UNION of the three tables, so
 * a page and the total count read the same rows. Each branch checks orgId.
 */
export function documentKeys(
  orgId: string,
  filters: BranchFilters,
  db: Db = sharedDb,
) {
  // Only a side with an enabled kind joins the UNION: gated, the SQL is as before.
  const fromDocument = (type: "expense" | "invoice", where: SQL | undefined) =>
    where &&
    db
      .select({
        type: sql<DocumentKey["type"]>`${sql.raw(`'${type}'`)}::text`.as(
          "type",
        ),
        id: sql<string>`${documents.id}`.as("id"),
        sort_date: sql<string | null>`${documents.issueDate}`.as("sort_date"),
      })
      .from(documents)
      .where(where);
  const extra = [
    fromDocument("expense", filters.documentExpense),
    fromDocument("invoice", filters.documentInvoice),
  ].filter((q) => q !== undefined);
  return unionAll(
    db
      .select({
        type: sql<DocumentKey["type"]>`'expense'::text`.as("type"),
        id: sql<string>`${expenses.id}`.as("id"),
        sort_date: sql<string | null>`${expenses.expenseDate}`.as("sort_date"),
      })
      .from(expenses)
      .where(and(eq(expenses.orgId, orgId), filters.expense)),
    db
      .select({
        type: sql<DocumentKey["type"]>`'invoice'::text`.as("type"),
        id: sql<string>`${invoices.id}`.as("id"),
        sort_date: sql<string | null>`${invoices.issueDate}`.as("sort_date"),
      })
      .from(invoices)
      .where(and(eq(invoices.orgId, orgId), filters.invoice)),
    db
      .select({
        type: sql<DocumentKey["type"]>`'source'::text`.as("type"),
        id: sql<string>`${inboundDocuments.id}`.as("id"),
        sort_date: sql<string | null>`${sourceDateSql}`.as("sort_date"),
      })
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
          filters.source,
        ),
      ),
    ...extra,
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
): Promise<DocumentKey[]> {
  const rows = await documentKeys(orgId, filters, db)
    .orderBy(sql`sort_date desc nulls last`, sql`"type"`, sql`"id"`)
    .limit(limit)
    .offset(offset);
  return rows.map(({ type, id }) => ({ type, id }));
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
  expenseIds: string[],
  invoiceIds: string[],
  db: Db,
  documentIds: string[] = [],
): Promise<Set<string>> {
  const [fromExpenses, fromInvoices, fromDocuments] = await Promise.all([
    expenseIds.length
      ? db
          .selectDistinct({ id: expenseAttachments.expenseId })
          .from(expenseAttachments)
          .where(
            and(
              inArray(expenseAttachments.expenseId, expenseIds),
              isNull(expenseAttachments.inboundDocumentId),
            ),
          )
      : [],
    invoiceIds.length
      ? db
          .selectDistinct({ id: invoiceAttachments.invoiceId })
          .from(invoiceAttachments)
          .where(
            and(
              inArray(invoiceAttachments.invoiceId, invoiceIds),
              isNull(invoiceAttachments.inboundDocumentId),
            ),
          )
      : [],
    documentIds.length
      ? db
          .selectDistinct({ id: documentAttachments.documentId })
          .from(documentAttachments)
          .where(
            and(
              inArray(documentAttachments.documentId, documentIds),
              eq(documentAttachments.provenance, "manual"),
            ),
          )
      : [],
  ]);
  return new Set(
    [...fromExpenses, ...fromInvoices, ...fromDocuments].map((r) => r.id),
  );
}

/**
 * One deduplicated, newest-first page of the org's documents. An expense or
 * invoice appears once; `foundIn` lists opentab unless created from a source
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
            documentKinds: options.documentKinds,
          }),
          db,
        );
  return documentsForKeys(orgId, keys, db, options.documentKinds);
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
  // Purchases read as the expense source of the old rows.
  const expenseSource =
    d.origin === "integration" ? EXPENSE_SOURCE.MYDATA : d.origin;
  const fromApp =
    type === "invoice"
      ? d.issuer !== "external"
      : !isSourceRecordExpense(expenseSource);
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
      expenseSource: type === "expense" ? expenseSource : undefined,
      invoiceOrigin: type === "invoice" ? d.issuer : undefined,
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
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<DocumentRow[]> {
  const idsOf = (type: DocumentKey["type"]) =>
    keys.filter((k) => k.type === type).map((k) => k.id);
  const expenseIds = idsOf("expense");
  const invoiceIds = idsOf("invoice");
  const sourceIds = idsOf("source");
  // Ids of the document table: unlike the old ones they are looked up only when enabled.
  const documentIds =
    documentKinds.length > 0 ? [...expenseIds, ...invoiceIds] : [];

  const [expenseRows, invoiceRows, sourceRows, documentRows] =
    await Promise.all([
      expenseIds.length
        ? db
            .select()
            .from(expenses)
            .where(
              and(eq(expenses.orgId, orgId), inArray(expenses.id, expenseIds)),
            )
        : [],
      invoiceIds.length
        ? db
            .select()
            .from(invoices)
            .where(
              and(eq(invoices.orgId, orgId), inArray(invoices.id, invoiceIds)),
            )
        : [],
      sourceIds.length
        ? db
            .select()
            .from(inboundDocuments)
            .where(
              and(
                eq(inboundDocuments.orgId, orgId),
                inArray(inboundDocuments.id, sourceIds),
              ),
            )
        : [],
      loadDocuments(db, orgId, documentIds),
    ]);

  const [sourcesFor, uploaded] = await Promise.all([
    linkedSources(orgId, expenseIds, invoiceIds, db, documentIds),
    withManualAttachment(expenseIds, invoiceIds, db, documentIds),
  ]);
  const foundIn = (id: string, fromApp: boolean) => [
    ...(fromApp ? [OPENTAB] : []),
    ...(sourcesFor.get(id) ?? []),
  ];

  const byKey = new Map<string, DocumentRow>();
  for (const e of expenseRows) {
    byKey.set(`expense:${e.id}`, {
      type: "expense",
      id: e.id,
      date: e.expenseDate,
      number: e.supplierInvoiceNumber || e.expenseNumber,
      counterparty: e.contactName,
      amount: e.total,
      currency: e.currencyCode,
      fileName: null,
      foundIn: foundIn(e.id, !isSourceRecordExpense(e.source)),
      badges: deriveBadges({
        type: "expense",
        expenseSource: e.source,
        linkedSources: sourcesFor.get(e.id) ?? [],
        hasManualAttachment: uploaded.has(e.id),
      }),
    });
  }
  for (const i of invoiceRows) {
    byKey.set(`invoice:${i.id}`, {
      type: "invoice",
      id: i.id,
      date: i.issueDate,
      number: i.invoiceNumber,
      counterparty: i.contactName,
      amount: i.total,
      currency: i.currencyCode,
      fileName: null,
      foundIn: foundIn(i.id, i.origin !== "external"),
      badges: deriveBadges({
        type: "invoice",
        invoiceOrigin: i.origin,
        linkedSources: sourcesFor.get(i.id) ?? [],
        hasManualAttachment: uploaded.has(i.id),
      }),
    });
  }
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
        d.source === INBOUND_DOCUMENT_SOURCE.MAILBOX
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
