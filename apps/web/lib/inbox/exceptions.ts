import { and, asc, eq, gte, lte, ne, notExists, or, sql } from "drizzle-orm";
import { companyZone } from "./company-day";
import type { AnyColumn, SQL } from "drizzle-orm";
import type { Difference } from "./reconcile-types";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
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
    relatedDocumentId: null,
    invoiceId: null,
    creditNoteId: null,
    inboxItemId: null,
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
    paymentId,
    waiting,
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
    ...(typeof waiting === "string" && { waiting: true }),
    ...(typeof reason === "string" && { reason }),
    ...(typeof quote === "string" && { quote }),
    ...(typeof paymentId === "string" && { paymentId }),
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
  const purchaseRow = (kind: ExceptionKind, i: IssueRow) =>
    row(kind, {
      expenseId: i.id,
      documentId: i.id,
      documentKind: i.kind as "bill" | "supplier_credit",
      date: i.date,
    });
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
        eq(documentFlags.inboxItemId, inboxItems.id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  const sourceDate = sourceDateSql(await companyZone(db, orgId));
  const conditions = [
    eq(inboxItems.orgId, orgId),
    eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
  ];
  const inPeriod = [];
  if (period?.from) inPeriod.push(gte(sourceDate, period.from));
  if (period?.to) inPeriod.push(lte(sourceDate, period.to));
  // A record with no real date is a to-do in any period (the Inbox keeps it).
  if (inPeriod.length > 0) {
    conditions.push(
      (keepUndated
        ? or(undatedSourceSql, and(...inPeriod))
        : and(...inPeriod)) as SQL,
    );
  }
  const unprocessed = await db
    .select({ id: inboxItems.id, date: sourceDate })
    .from(inboxItems)
    .where(and(...conditions, notExists(openFlag)))
    .orderBy(...newestFirst(sourceDate, inboxItems.id));

  const flags = await db
    .select({
      id: documentFlags.id,
      inboxItemId: documentFlags.inboxItemId,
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
        inboxItemId: d.id,
        date: d.date,
      }),
    ),
    ...flags.map((f) =>
      row("open_flag", {
        flagId: f.id,
        ...onDocument.get(f.id),
        inboxItemId: f.inboxItemId,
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
  db: Db,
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
  options: { period?: ExceptionPeriod },
  db: Db,
): Promise<ExceptionRow[]> {
  return sortByGroup(await sourceExceptions(db, orgId, options.period, true));
}
