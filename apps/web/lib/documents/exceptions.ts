import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { AnyColumn, SQL } from "drizzle-orm";
import type { Difference } from "./reconcile-types";
import {
  contacts,
  documentFlags,
  expenseAttachments,
  expenseItems,
  expenses,
  inboundDocuments,
  invoiceAttachments,
  invoices,
  organisations,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { bookedVatAgrees } from "./booked-vat";
import { flagDocumentSlots } from "./flag-documents";
import { sortByGroup } from "./group-exceptions";
import { isSourceRecordExpense } from "./expense-source";
import { sourceDateSql, undatedSourceSql } from "./source-date";
import type { ExceptionKind, ExceptionRow, FlagDetail } from "./types";
import { missingVatCondition } from "./missing-vat-condition";
import {
  documentIssueRows,
  type DocumentIssues,
  type IssueRow,
} from "./document-issues";
import { DOCUMENT_READ_KINDS } from "./read-kinds";
import type { Kind } from "@/lib/books";

/** Merges two lists that are each newest first (then id) into one, as one query would. */
function mergeNewest<T extends { id: string; date: string | null }>(
  a: T[],
  b: T[],
): T[] {
  if (b.length === 0) return a;
  return [...a, ...b].sort((x, y) => {
    if (x.date !== y.date) {
      if (x.date === null) return 1;
      if (y.date === null) return -1;
      return x.date < y.date ? 1 : -1;
    }
    return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
  });
}

export type ExceptionPeriod = { from?: string; to?: string };

function row(
  kind: ExceptionKind,
  fields: Partial<Omit<ExceptionRow, "kind">>,
): ExceptionRow {
  return {
    kind,
    expenseId: null,
    relatedExpenseId: null,
    invoiceId: null,
    creditNoteId: null,
    inboundDocumentId: null,
    flagId: null,
    flagKind: null,
    flagDetail: null,
    date: null,
    ...fields,
  };
}

const isCandidate = (
  c: unknown,
): c is NonNullable<FlagDetail["candidates"]>[number] => {
  const { type, id, differences } = (c ?? {}) as Record<string, unknown>;
  return (
    (type === "expense" || type === "invoice" || type === "credit_note") &&
    typeof id === "string" &&
    Array.isArray(differences)
  );
};

function flagDetail(detail: unknown): FlagDetail | null {
  if (!detail || typeof detail !== "object") return null;
  const {
    documentAmount,
    canonicalAmount,
    documentVat,
    canonicalVat,
    reason,
    differences,
    candidates,
    candidateCount,
  } = detail as Record<string, unknown>;
  const amount = (v: unknown) => (typeof v === "string" ? v : null);
  const bookedVat = amount(documentVat);
  const taxAmount = amount(canonicalVat);
  return {
    documentAmount: amount(documentAmount),
    canonicalAmount: amount(canonicalAmount),
    documentVat: bookedVat,
    canonicalVat: taxAmount,
    vatDiffers:
      taxAmount !== null && !bookedVatAgrees({ bookedVat }, { taxAmount }),
    ...(reason === "cancelled" && { cancelled: true }),
    ...(typeof reason === "string" && { reason }),
    ...(Array.isArray(differences) && {
      differences: differences as Difference[],
    }),
    ...(typeof candidateCount === "number" && { candidateCount }),
    ...(Array.isArray(candidates) && {
      candidates: candidates.filter(isCandidate),
    }),
  };
}

/** A fixed order for a to-do group: newest first, then id for ties. */
const newestFirst = (date: AnyColumn | SQL, id: AnyColumn) => [
  sql`${date} desc nulls last`,
  asc(id),
];

function expenseRange(orgId: string, period?: ExceptionPeriod): SQL {
  const conditions = [eq(expenses.orgId, orgId)];
  if (period?.from) conditions.push(gte(expenses.expenseDate, period.from));
  if (period?.to) conditions.push(lte(expenses.expenseDate, period.to));
  return and(...conditions) as SQL;
}

async function expenseExceptions(
  db: Db,
  orgId: string,
  period?: ExceptionPeriod,
  fromDocument?: Pick<DocumentIssues, "receipt" | "category">,
): Promise<ExceptionRow[]> {
  const rows: ExceptionRow[] = [];
  const hasAttachment = db
    .select({ one: sql`1` })
    .from(expenseAttachments)
    .where(eq(expenseAttachments.expenseId, expenses.id));

  const missingReceipt = await db
    .select({
      id: expenses.id,
      date: expenses.expenseDate,
      source: expenses.source,
    })
    .from(expenses)
    .where(and(expenseRange(orgId, period), notExists(hasAttachment)))
    .orderBy(...newestFirst(expenses.expenseDate, expenses.id));
  const receipts = mergeNewest(
    missingReceipt.map((e) => ({
      id: e.id,
      date: e.date,
      received: isSourceRecordExpense(e.source),
    })),
    fromDocument?.receipt ?? [],
  );
  for (const e of receipts) {
    rows.push(
      row(e.received ? "received_missing_pdf" : "expense_missing_receipt", {
        expenseId: e.id,
        date: e.date,
      }),
    );
  }

  const missingCategory = await db
    .select({ id: expenses.id, date: expenses.expenseDate })
    .from(expenses)
    .where(and(expenseRange(orgId, period), isNull(expenses.categoryId)))
    .orderBy(...newestFirst(expenses.expenseDate, expenses.id));
  for (const e of mergeNewest(missingCategory, fromDocument?.category ?? [])) {
    rows.push(
      row("expense_missing_category", { expenseId: e.id, date: e.date }),
    );
  }

  return rows;
}

async function missingVatExceptions(
  db: Db,
  orgId: string,
  period?: ExceptionPeriod,
  fromDocument: IssueRow[] = [],
): Promise<ExceptionRow[]> {
  const missing = await db
    .select({ id: expenses.id, date: expenses.expenseDate })
    .from(expenses)
    .where(and(expenseRange(orgId, period), missingVatCondition(orgId)))
    .orderBy(...newestFirst(expenses.expenseDate, expenses.id));
  return mergeNewest(missing, fromDocument).map((c) =>
    row("expense_missing_vat", { expenseId: c.id, date: c.date }),
  );
}

async function invoiceExceptions(
  db: Db,
  orgId: string,
  period?: ExceptionPeriod,
  fromDocument: IssueRow[] = [],
): Promise<ExceptionRow[]> {
  const conditions = [
    eq(invoices.orgId, orgId),
    eq(invoices.origin, "external"),
  ];
  if (period?.from) conditions.push(gte(invoices.issueDate, period.from));
  if (period?.to) conditions.push(lte(invoices.issueDate, period.to));
  const hasAttachment = db
    .select({ one: sql`1` })
    .from(invoiceAttachments)
    .where(eq(invoiceAttachments.invoiceId, invoices.id));
  const missing = await db
    .select({ id: invoices.id, date: invoices.issueDate })
    .from(invoices)
    .where(and(...conditions, notExists(hasAttachment)))
    .orderBy(...newestFirst(invoices.issueDate, invoices.id));
  return mergeNewest(missing, fromDocument).map((i) =>
    row("issued_missing_pdf", { invoiceId: i.id, date: i.date }),
  );
}

async function sourceExceptions(
  db: Db,
  orgId: string,
  period?: ExceptionPeriod,
  keepUndated = false,
  documentKinds: readonly Kind[] = [],
): Promise<ExceptionRow[]> {
  const openFlag = db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, inboundDocuments.id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  const conditions = [
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
  ];
  const inPeriod = [];
  if (period?.from) inPeriod.push(gte(sourceDateSql, period.from));
  if (period?.to) inPeriod.push(lte(sourceDateSql, period.to));
  // A record with no real date is a to-do in any period (the Inbox keeps it).
  if (inPeriod.length > 0) {
    conditions.push(
      (keepUndated
        ? or(undatedSourceSql, and(...inPeriod))
        : and(...inPeriod)) as SQL,
    );
  }
  const unprocessed = await db
    .select({ id: inboundDocuments.id, date: sourceDateSql })
    .from(inboundDocuments)
    .where(and(...conditions, notExists(openFlag)))
    .orderBy(...newestFirst(sourceDateSql, inboundDocuments.id));

  const flags = await db
    .select({
      id: documentFlags.id,
      expenseId: documentFlags.expenseId,
      relatedExpenseId: documentFlags.relatedExpenseId,
      invoiceId: documentFlags.invoiceId,
      creditNoteId: documentFlags.creditNoteId,
      inboundDocumentId: documentFlags.inboundDocumentId,
      kind: documentFlags.kind,
      detail: documentFlags.detailJson,
    })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        ne(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    )
    .orderBy(...newestFirst(documentFlags.createdAt, documentFlags.id));

  const onDocument = await flagDocumentSlots(
    db,
    orgId,
    flags.map((f) => f.id),
    documentKinds,
  );
  return [
    ...unprocessed.map((d) =>
      row("unprocessed_source_record", {
        inboundDocumentId: d.id,
        date: d.date,
      }),
    ),
    ...flags.map((f) =>
      row("open_flag", {
        flagId: f.id,
        expenseId: f.expenseId,
        relatedExpenseId: f.relatedExpenseId,
        invoiceId: f.invoiceId,
        creditNoteId: f.creditNoteId,
        ...onDocument.get(f.id),
        inboundDocumentId: f.inboundDocumentId,
        flagKind: f.kind,
        flagDetail: flagDetail(f.detail),
      }),
    ),
  ];
}

/**
 * Lists org items needing attention. `period` filters expense or issue date
 * only; open flags are not. Foreign suppliers with zero VAT are never listed as
 * `expense_missing_vat`.
 */
export async function listExceptions(
  orgId: string,
  options: { period?: ExceptionPeriod; documentKinds?: readonly Kind[] } = {},
  db: Db = sharedDb,
): Promise<ExceptionRow[]> {
  const { period } = options;
  const fromDocument = await documentIssueRows(
    db,
    orgId,
    period,
    options.documentKinds ?? DOCUMENT_READ_KINDS,
  );
  const [expenseRows, vatRows, invoiceRows, sourceRows] = await Promise.all([
    expenseExceptions(db, orgId, period, fromDocument),
    missingVatExceptions(db, orgId, period, fromDocument.vat),
    invoiceExceptions(db, orgId, period, fromDocument.externalPdf),
    sourceExceptions(
      db,
      orgId,
      period,
      false,
      options.documentKinds ?? DOCUMENT_READ_KINDS,
    ),
  ]);
  return [...expenseRows, ...vatRows, ...invoiceRows, ...sourceRows];
}

/**
 * Inbox: open flags, then unmatched source records, newest first per kind.
 * Checks on booked expenses and invoices are not here. The length is the
 * page's count, so count the returned array, not a page of it.
 */
export async function listInbox(
  orgId: string,
  options: { period?: ExceptionPeriod; documentKinds?: readonly Kind[] } = {},
): Promise<ExceptionRow[]> {
  return sortByGroup(
    await sourceExceptions(
      sharedDb,
      orgId,
      options.period,
      true,
      options.documentKinds ?? DOCUMENT_READ_KINDS,
    ),
  );
}
