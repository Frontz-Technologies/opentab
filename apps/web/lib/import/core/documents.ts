import type { ImportMessage, RowResult } from "./types";
import { lineAmounts, MONEY_MAX_CENTS } from "./row-fields";
import { cellText } from "./cell-text";
import { MONEY_MAX } from "@/lib/validation";

type Row = RowResult<Record<string, unknown>>;

/**
 * The document number of each file row, by row number (header is line 1).
 * Rows without a number are not part of any document and map to undefined.
 */
export function documentNumbers(
  fileRows: Record<string, string>[],
  mapping: Record<string, string | null>,
  numberField: string,
  keepCase = false,
): Map<number, string | undefined> {
  const header = Object.entries(mapping).find(
    ([, f]) => f === numberField,
  )?.[0];
  const out = new Map<number, string | undefined>();
  fileRows.forEach((raw, i) => {
    const value = cellText(header ? raw[header] : undefined);
    // Case does not make a different document (the idempotency key agrees).
    out.set(
      i + 2,
      value ? (keepCase ? value : value.toLowerCase()) : undefined,
    );
  });
  return out;
}

/**
 * Makes each numbered invoice or credit note all-or-nothing. An unticked row
 * skips the whole document; its numbers join `skipped`. A blocked row blocks
 * all its rows, naming the bad row. Call again after each step that can block a
 * row; rows without a document number stand alone.
 */
export function blockIncompleteGroups(
  rows: Row[],
  numbers: Map<number, string | undefined>,
  skipped: ReadonlySet<number>,
  fileRows: Record<string, string>[],
  refused: (documentNumber: string, badRow: number) => ImportMessage,
): { rows: Row[]; skipped: Set<number> } {
  const skippedOut = new Set(skipped);
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const n = numbers.get(r.rowNumber);
    if (n === undefined) continue;
    groups.set(n, [...(groups.get(n) ?? []), r]);
  }
  for (const [, members] of groups) {
    if (members.some((m) => skippedOut.has(m.rowNumber))) {
      for (const m of members) skippedOut.add(m.rowNumber);
    }
  }

  const kept: Row[] = [];
  for (const r of rows) {
    if (skippedOut.has(r.rowNumber)) continue;
    const n = numbers.get(r.rowNumber);
    const bad =
      n === undefined || r.kind === "blocked"
        ? undefined
        : groups.get(n)?.find((m) => m.kind === "blocked");
    kept.push(
      bad && n !== undefined
        ? {
            kind: "blocked",
            rowNumber: r.rowNumber,
            raw: fileRows[r.rowNumber - 2] ?? {},
            messages: [refused(n, bad.rowNumber)],
          }
        : r,
    );
  }
  return { rows: kept, skipped: skippedOut };
}

/**
 * Refuses a whole document whose rows name different currencies. Rows with a
 * `currencyCode` only (call it after the empty ones got the organisation's).
 */
export function blockMixedCurrencies(
  rows: Row[],
  numbers: Map<number, string | undefined>,
  fileRows: Record<string, string>[],
  mixedMessage: (documentNumber: string, rowNumbers: string) => ImportMessage,
): Row[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const n = numbers.get(r.rowNumber);
    if (n === undefined || r.kind === "blocked") continue;
    if (typeof r.data.currencyCode !== "string" || !r.data.currencyCode)
      continue;
    groups.set(n, [...(groups.get(n) ?? []), r]);
  }
  const mixed = new Map<string, ImportMessage>();
  for (const [n, members] of groups) {
    const currencies = new Set(
      members.map((m) =>
        String(
          (m as { data: Record<string, unknown> }).data.currencyCode,
        ).toUpperCase(),
      ),
    );
    if (currencies.size > 1) {
      mixed.set(n, mixedMessage(n, members.map((m) => m.rowNumber).join(", ")));
    }
  }
  return rows.map((r): Row => {
    const n = numbers.get(r.rowNumber);
    const message = n === undefined ? undefined : mixed.get(n);
    return message === undefined || r.kind === "blocked"
      ? r
      : {
          kind: "blocked",
          rowNumber: r.rowNumber,
          raw: fileRows[r.rowNumber - 2] ?? {},
          messages: [message],
        };
  });
}

/**
 * Refuses a whole document whose line taxes sum past the money limit: that sum
 * is stored in one column after the lines save. Unnumbered rows are single-line;
 * the line check covers them.
 */
export function blockOverflowingTax(
  rows: Row[],
  numbers: Map<number, string | undefined>,
  fileRows: Record<string, string>[],
  tooHigh: (documentNumber: string, max: number) => ImportMessage,
): Row[] {
  const sums = new Map<string, bigint>();
  for (const r of rows) {
    const n = numbers.get(r.rowNumber);
    if (n === undefined || r.kind === "blocked") continue;
    const line = lineAmounts(
      r.data as { quantity: string; unitPrice: string; taxRate: string },
    );
    if (line) sums.set(n, (sums.get(n) ?? BigInt(0)) + line.tax);
  }
  return rows.map((r): Row => {
    const n = numbers.get(r.rowNumber);
    const sum = n === undefined ? undefined : sums.get(n);
    return n === undefined ||
      sum === undefined ||
      sum <= MONEY_MAX_CENTS ||
      r.kind === "blocked"
      ? r
      : {
          kind: "blocked",
          rowNumber: r.rowNumber,
          raw: fileRows[r.rowNumber - 2] ?? {},
          messages: [tooHigh(n, MONEY_MAX)],
        };
  });
}

// The column that names a document, for the entities that have documents of
// several rows.
export const DOCUMENT_NUMBER_FIELD: Record<string, string> = {
  invoices: "invoiceNumber",
  "credit-notes": "creditNoteNumber",
};

/**
 * Settles import rows with blockIncompleteGroups, grouping by the entity's
 * document number column; entities without documents only drop unticked rows.
 */
export function documentSettler(
  entityKey: string,
  fileRows: Record<string, string>[],
  mapping: Record<string, string | null>,
  skipped: ReadonlySet<number>,
): (rows: Row[]) => Row[] {
  const numberField = DOCUMENT_NUMBER_FIELD[entityKey];
  const numbers = numberField
    ? documentNumbers(fileRows, mapping, numberField)
    : new Map<number, string | undefined>();
  // Messages show the number as the first row of the document wrote it.
  const written = numberField
    ? documentNumbers(fileRows, mapping, numberField, true)
    : new Map<number, string | undefined>();
  const labels = new Map<string, string>();
  for (const [row, key] of numbers) {
    const original = written.get(row);
    if (key !== undefined && original !== undefined && !labels.has(key)) {
      labels.set(key, original);
    }
  }
  const label = (key: string) => labels.get(key) ?? key;
  return (rows) =>
    blockIncompleteGroups(
      blockOverflowingTax(
        blockMixedCurrencies(rows, numbers, fileRows, (n, r) => ({
          key: "errorMixedCurrencies",
          values: { number: label(n), rows: r },
        })),
        numbers,
        fileRows,
        (n, max) => ({
          key: "errorDocumentTaxTooHigh",
          values: { number: label(n), max },
        }),
      ),
      numbers,
      skipped,
      fileRows,
      (n, row) => ({
        key: "errorDocumentRefused",
        values: { number: label(n), row },
      }),
    ).rows;
}
