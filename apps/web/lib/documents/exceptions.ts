import { and, asc, eq, gte, lte, ne, notExists, or, sql } from "drizzle-orm";
import type { AnyColumn, SQL } from "drizzle-orm";
import type { Difference } from "./reconcile-types";
import {
  documentFlags,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { bookedVatAgrees } from "./booked-vat";
import { flagDocumentSlots } from "./flag-documents";
import { sortByGroup } from "./group-exceptions";
import { sourceDateSql, undatedSourceSql } from "./source-date";
import type { ExceptionKind, ExceptionRow, FlagDetail } from "./types";
import {
  documentIssueRows,
  type DocumentIssues,
  type IssueRow,
} from "./document-issues";
import { doubtStillStands } from "./payment-doubt";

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
    quote,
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
    ...(typeof quote === "string" && { quote }),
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

/** Bills and supplier credits with no file or no category, newest first. */
function purchaseExceptions(fromDocument: DocumentIssues): ExceptionRow[] {
  const purchaseRow = (kind: ExceptionKind, { id, date }: IssueRow) =>
    row(kind, { expenseId: id, documentId: id, date });
  return [
    ...fromDocument.receipt.map((i) =>
      purchaseRow(
        i.received ? "received_missing_pdf" : "expense_missing_receipt",
        i,
      ),
    ),
    ...fromDocument.category.map((i) =>
      purchaseRow("expense_missing_category", i),
    ),
    ...fromDocument.vat.map((i) => purchaseRow("expense_missing_vat", i)),
  ];
}

/** External invoices with no file. */
function invoiceExceptions(missing: IssueRow[]): ExceptionRow[] {
  return missing.map((i) =>
    row("issued_missing_pdf", { invoiceId: i.id, date: i.date }),
  );
}

async function sourceExceptions(
  db: Db,
  orgId: string,
  period?: ExceptionPeriod,
  keepUndated = false,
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
        doubtStillStands(db, orgId),
      ),
    )
    .orderBy(...newestFirst(documentFlags.createdAt, documentFlags.id));

  const onDocument = await flagDocumentSlots(
    db,
    orgId,
    flags.map((f) => f.id),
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
  options: { period?: ExceptionPeriod } = {},
  db: Db = sharedDb,
): Promise<ExceptionRow[]> {
  const { period } = options;
  const fromDocument = await documentIssueRows(db, orgId, period);
  return [
    ...purchaseExceptions(fromDocument),
    ...invoiceExceptions(fromDocument.externalPdf),
    ...(await sourceExceptions(db, orgId, period)),
  ];
}

/**
 * Inbox: open flags, then unmatched source records, newest first per kind.
 * Checks on booked expenses and invoices are not here. The length is the
 * page's count, so count the returned array, not a page of it.
 */
export async function listInbox(
  orgId: string,
  options: { period?: ExceptionPeriod } = {},
): Promise<ExceptionRow[]> {
  return sortByGroup(
    await sourceExceptions(sharedDb, orgId, options.period, true),
  );
}
