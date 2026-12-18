import { and, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import {
  expenseAttachments,
  expenses,
  inboundDocuments,
  invoiceAttachments,
  invoices,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { deriveBadges } from "./badges";
import { isSourceRecordExpense } from "./expense-source";
import {
  expenseConditions,
  invoiceConditions,
  sourceConditions,
  type DocumentFilters,
} from "./list-filters";
import { effectiveSourceDate, sourceDateSql } from "./source-date";
import { signedAmount } from "./signed-amount";
import type { DocumentRow } from "./types";

const OPENTAB = "opentab";
const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

/** Maps an expense or invoice id to the sources of its non-ignored links. */
async function linkedSources(
  orgId: string,
  expenseIds: string[],
  invoiceIds: string[],
): Promise<Map<string, Set<string>>> {
  const links = [
    ...(expenseIds.length
      ? [inArray(inboundDocuments.matchedExpenseId, expenseIds)]
      : []),
    ...(invoiceIds.length
      ? [inArray(inboundDocuments.matchedInvoiceId, invoiceIds)]
      : []),
  ];
  const sourcesFor = new Map<string, Set<string>>();
  if (links.length === 0) return sourcesFor;

  const rows = await db
    .select({
      expenseId: inboundDocuments.matchedExpenseId,
      invoiceId: inboundDocuments.matchedInvoiceId,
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
    const id = row.expenseId ?? row.invoiceId;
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
export type BranchFilters = Partial<Record<DocumentKey["type"], SQL>>;

/** The list filters as extra conditions for each branch of the UNION. */
function branchFilters(orgId: string, filters: DocumentFilters): BranchFilters {
  return {
    expense: expenseConditions(orgId, filters),
    invoice: invoiceConditions(orgId, filters),
    source: sourceConditions(orgId, filters),
  };
}

/**
 * The keys of every document that passes the filters: one UNION of the three
 * tables, so a page and the total count read the same rows. `filters` adds
 * conditions to a branch, and every branch keeps its own organisation check.
 */
function documentKeys(orgId: string, filters: BranchFilters) {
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
  );
}

/**
 * The ids of one page, in the list's single stable order: date descending
 * (rows with no date last), then type, then id. The database sorts and cuts
 * the UNION, so paging gives each row exactly once.
 */
export async function pageKeys(
  orgId: string,
  limit: number,
  offset: number,
  filters: BranchFilters = {},
): Promise<DocumentKey[]> {
  const rows = await documentKeys(orgId, filters)
    .orderBy(sql`sort_date desc nulls last`, sql`"type"`, sql`"id"`)
    .limit(limit)
    .offset(offset);
  return rows.map(({ type, id }) => ({ type, id }));
}

/** How many documents pass the filters, counted over the same UNION as the list. */
export async function countDocuments(
  orgId: string,
  filters: DocumentFilters = {},
): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(
      documentKeys(orgId, branchFilters(orgId, filters)).as("document_keys"),
    );
  return row?.total ?? 0;
}

/** Ids of documents that have a file the user added, not one from a source row. */
async function withManualAttachment(
  expenseIds: string[],
  invoiceIds: string[],
): Promise<Set<string>> {
  const [fromExpenses, fromInvoices] = await Promise.all([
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
  ]);
  return new Set([...fromExpenses, ...fromInvoices].map((r) => r.id));
}

/**
 * One deduplicated, newest-first page of the org's documents. An expense or
 * invoice appears once, with `foundIn` listing where it exists: "opentab"
 * (unless it was created from a source record) plus each linked source that
 * has not been ignored. Source rows with no link appear on their own. The
 * order is total, so consecutive pages never repeat or skip a row.
 */
export async function listDocuments(
  orgId: string,
  options: { limit?: number; offset?: number } & DocumentFilters = {},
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
        );
  return documentsForKeys(orgId, keys);
}

/** Loads the rows of one page of keys, in the order of the keys. */
export async function documentsForKeys(
  orgId: string,
  keys: DocumentKey[],
): Promise<DocumentRow[]> {
  const idsOf = (type: DocumentKey["type"]) =>
    keys.filter((k) => k.type === type).map((k) => k.id);
  const expenseIds = idsOf("expense");
  const invoiceIds = idsOf("invoice");
  const sourceIds = idsOf("source");

  const [expenseRows, invoiceRows, sourceRows] = await Promise.all([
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
  ]);

  const [sourcesFor, uploaded] = await Promise.all([
    linkedSources(orgId, expenseIds, invoiceIds),
    withManualAttachment(expenseIds, invoiceIds),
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
