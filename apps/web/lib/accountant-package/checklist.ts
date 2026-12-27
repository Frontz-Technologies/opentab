import { and, eq, inArray } from "drizzle-orm";
import { expenses, inboundDocuments, invoices } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { issueDatesOf, type Kind } from "@/lib/books";
import {
  DOCUMENT_READ_KINDS,
  listExceptions,
  sourceDateSql,
} from "@/lib/documents";
import type { ExceptionRow } from "@/lib/documents";
import {
  collectPackageDocuments,
  type DocumentType,
  type PackageSection,
} from "./collect-documents";
import { monthRange } from "./period";

/** Exception kinds already shown as missing-file or to-check rows. */
const MISSING_FILE_KINDS = new Set([
  "expense_missing_receipt",
  "issued_missing_pdf",
  "received_missing_pdf",
  "unprocessed_source_record",
]);

export type MissingFileRow = {
  section: PackageSection;
  documentType: DocumentType;
  documentId: string;
  date: string;
  counterparty: string | null;
  number: string | null;
};

export type MonthChecklist = {
  period: string;
  counts: {
    issued: number;
    received: number;
    missing: number;
    /** Invoices from the tax office without a file: nothing to add. */
    unavailable: number;
    /** Source records that never became an invoice or expense. */
    unmatched: number;
  };
  missing: MissingFileRow[];
  /** Unmatched source records of the month, with or without a file. */
  unmatched: MissingFileRow[];
  exceptions: ExceptionRow[];
};

/**
 * Open flags are not period-filtered by the documents module. Keep the ones
 * whose document (expense, invoice or source record) falls in the month.
 */
async function flagsInMonth(
  db: Db,
  orgId: string,
  rows: ExceptionRow[],
  from: string,
  to: string,
  documentKinds: readonly Kind[],
): Promise<ExceptionRow[]> {
  const ids = (pick: (r: ExceptionRow) => string | null) => [
    ...new Set(rows.map(pick).filter((id): id is string => id !== null)),
  ];
  const expenseIds = ids((r) => r.expenseId);
  const invoiceIds = ids((r) => r.invoiceId);
  const sourceIds = ids((r) => r.inboundDocumentId);
  // A card of a document carries its id in the slot of its old kind.
  const documentIds = [
    ...new Set([...expenseIds, ...invoiceIds, ...ids((r) => r.creditNoteId)]),
  ];
  const [expenseDates, invoiceDates, sourceDates, byDocument] =
    await Promise.all([
      expenseIds.length === 0
        ? []
        : db
            .select({ id: expenses.id, date: expenses.expenseDate })
            .from(expenses)
            .where(
              and(eq(expenses.orgId, orgId), inArray(expenses.id, expenseIds)),
            ),
      invoiceIds.length === 0
        ? []
        : db
            .select({ id: invoices.id, date: invoices.issueDate })
            .from(invoices)
            .where(
              and(eq(invoices.orgId, orgId), inArray(invoices.id, invoiceIds)),
            ),
      sourceIds.length === 0
        ? []
        : db
            .select({ id: inboundDocuments.id, date: sourceDateSql })
            .from(inboundDocuments)
            .where(
              and(
                eq(inboundDocuments.orgId, orgId),
                inArray(inboundDocuments.id, sourceIds),
              ),
            ),
      issueDatesOf(db, orgId, documentIds, documentKinds),
    ]);
  const dateOf = (list: { id: string; date: string }[]) =>
    new Map(list.map((d) => [d.id, d.date]));
  const byExpense = dateOf(expenseDates);
  const byInvoice = dateOf(invoiceDates);
  const bySource = dateOf(sourceDates);
  return rows.filter((r) => {
    const date =
      (r.expenseId && byExpense.get(r.expenseId)) ||
      (r.invoiceId && byInvoice.get(r.invoiceId)) ||
      [r.expenseId, r.invoiceId, r.creditNoteId]
        .map((id) => (id ? byDocument.get(id) : undefined))
        .find(Boolean) ||
      (r.inboundDocumentId && bySource.get(r.inboundDocumentId)) ||
      null;
    return date !== null && date >= from && date <= to;
  });
}

/**
 * Month checklist. MISSING.txt can list more than the page shows: the build
 * counts stored files gone from storage; the page does not check storage.
 */
export async function getMonthChecklist(
  orgId: string,
  period: string,
  db: Db = sharedDb,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<MonthChecklist> {
  const { from, to } = monthRange(period);
  const [entries, exceptions] = await Promise.all([
    collectPackageDocuments(orgId, period, db, documentKinds),
    listExceptions(orgId, { period: { from, to }, documentKinds }, db),
  ]);

  const others = exceptions.filter((e) => !MISSING_FILE_KINDS.has(e.kind));
  const documents = (section: PackageSection) =>
    new Set(
      entries.filter((e) => e.section === section).map((e) => e.documentId),
    ).size;

  const row = ({
    section,
    documentType,
    documentId,
    date,
    counterparty,
    number,
  }: MissingFileRow): MissingFileRow => ({
    section,
    documentType,
    documentId,
    date,
    counterparty,
    number,
  });
  const missing = entries
    .filter((e) => e.source.kind === "missing" && e.section !== "unmatched")
    .map(row);
  const unmatched = entries.filter((e) => e.section === "unmatched").map(row);
  const unmatchedIds = new Set(unmatched.map((u) => u.documentId));

  return {
    period,
    counts: {
      issued: documents("issued"),
      received: documents("received"),
      missing: missing.length,
      unavailable: entries.filter((e) => e.source.kind === "unavailable")
        .length,
      unmatched: unmatched.length,
    },
    missing,
    unmatched,
    exceptions: [
      ...others.filter((e) => e.kind !== "open_flag"),
      ...(await flagsInMonth(
        db,
        orgId,
        // A flag on a record listed under "to check" would show it twice.
        others.filter(
          (e) =>
            e.kind === "open_flag" &&
            !(e.inboundDocumentId && unmatchedIds.has(e.inboundDocumentId)),
        ),
        from,
        to,
        documentKinds,
      )),
    ],
  };
}
