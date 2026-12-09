import { and, eq, inArray } from "drizzle-orm";
import { expenses, inboundDocuments, invoices } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { listExceptions, sourceDateSql } from "@/lib/documents";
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
  orgId: string,
  rows: ExceptionRow[],
  from: string,
  to: string,
): Promise<ExceptionRow[]> {
  const ids = (pick: (r: ExceptionRow) => string | null) => [
    ...new Set(rows.map(pick).filter((id): id is string => id !== null)),
  ];
  const expenseIds = ids((r) => r.expenseId);
  const invoiceIds = ids((r) => r.invoiceId);
  const sourceIds = ids((r) => r.inboundDocumentId);
  const [expenseDates, invoiceDates, sourceDates] = await Promise.all([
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
      (r.inboundDocumentId && bySource.get(r.inboundDocumentId)) ||
      null;
    return date !== null && date >= from && date <= to;
  });
}

/**
 * What the accountant package for a month contains and what is missing.
 * The missing-file rows come from the same collection as `MISSING.txt`. The
 * build also treats a stored file that is gone from storage as missing; the
 * page does not look in storage, so `MISSING.txt` can list more than the
 * page shows. Other exceptions come from the documents module, without the
 * three missing-file kinds and with open flags of other months removed.
 */
export async function getMonthChecklist(
  orgId: string,
  period: string,
): Promise<MonthChecklist> {
  const { from, to } = monthRange(period);
  const [entries, exceptions] = await Promise.all([
    collectPackageDocuments(orgId, period),
    listExceptions(orgId, { period: { from, to } }),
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
        orgId,
        // A flag on a record listed under "to check" would show it twice.
        others.filter(
          (e) =>
            e.kind === "open_flag" &&
            !(e.inboundDocumentId && unmatchedIds.has(e.inboundDocumentId)),
        ),
        from,
        to,
      )),
    ],
  };
}
