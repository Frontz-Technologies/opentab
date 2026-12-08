import { listExceptions } from "@/lib/documents";
import type { ExceptionRow } from "@/lib/documents";
import {
  collectPackageDocuments,
  type DocumentType,
  type PackageSection,
} from "./collect-documents";
import { monthRange } from "./period";

/** Exception kinds already shown as missing-file rows. */
const MISSING_FILE_KINDS = new Set([
  "expense_missing_receipt",
  "issued_missing_pdf",
  "received_missing_pdf",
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
  counts: { issued: number; received: number; missing: number };
  missing: MissingFileRow[];
  exceptions: ExceptionRow[];
};

/**
 * What the accountant package for a month contains and what is missing.
 * The missing-file rows come from the same collection as `MISSING.txt`, so
 * the page and the ZIP cannot disagree. Other exceptions come from the
 * documents module, without the three missing-file kinds.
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

  const documents = (section: PackageSection) =>
    new Set(
      entries.filter((e) => e.section === section).map((e) => e.documentId),
    ).size;

  const missing = entries
    .filter((e) => e.source.kind === "missing")
    .map(
      ({ section, documentType, documentId, date, counterparty, number }) => ({
        section,
        documentType,
        documentId,
        date,
        counterparty,
        number,
      }),
    );

  return {
    period,
    counts: {
      issued: documents("issued"),
      received: documents("received"),
      missing: missing.length,
    },
    missing,
    exceptions: exceptions.filter((e) => !MISSING_FILE_KINDS.has(e.kind)),
  };
}
