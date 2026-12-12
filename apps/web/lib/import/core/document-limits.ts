import { documentNumbers } from "./documents";
import type { RowResult } from "./types";

type Row = RowResult<Record<string, unknown>>;

// A document is saved in one statement. postgres-js refuses a statement with
// more than 65534 parameters, which a document of about 4,000 rows reaches.
export const MAX_DOCUMENT_ROWS = 1000;

const NUMBER_FIELD: Record<string, string> = {
  invoices: "invoiceNumber",
  "credit-notes": "creditNoteNumber",
};

/**
 * Returns a function that refuses every row of a numbered document with more
 * than MAX_DOCUMENT_ROWS rows (error file, original file values). Entities
 * without documents, and rows without a number, are left alone.
 */
export function oversizedDocumentBlocker(
  entityKey: string,
  fileRows: Record<string, string>[],
  mapping: Record<string, string | null>,
  tooLongText: (documentNumber: string, max: number) => string,
): (rows: Row[]) => Row[] {
  const field = NUMBER_FIELD[entityKey];
  if (!field) return (rows) => rows;
  const numbers = documentNumbers(fileRows, mapping, field);
  const written = documentNumbers(fileRows, mapping, field, true);
  const sizes = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const [row, key] of numbers) {
    if (key === undefined) continue;
    sizes.set(key, (sizes.get(key) ?? 0) + 1);
    if (!labels.has(key)) labels.set(key, written.get(row) ?? key);
  }
  return (rows) =>
    rows.map((r): Row => {
      const key = numbers.get(r.rowNumber);
      if (
        r.kind === "blocked" ||
        key === undefined ||
        (sizes.get(key) ?? 0) <= MAX_DOCUMENT_ROWS
      ) {
        return r;
      }
      return {
        kind: "blocked",
        rowNumber: r.rowNumber,
        raw: fileRows[r.rowNumber - 2] ?? {},
        messages: [tooLongText(labels.get(key) ?? key, MAX_DOCUMENT_ROWS)],
      };
    });
}
