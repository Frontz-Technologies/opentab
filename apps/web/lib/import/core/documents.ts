import type { RowResult } from "./types";
import { lineAmounts, MONEY_MAX_CENTS } from "./row-fields";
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
    const value = header ? raw[header] : undefined;
    // Case does not make a different document (the idempotency key agrees).
    out.set(
      i + 2,
      value ? (keepCase ? value : value.toLowerCase()) : undefined,
    );
  });
  return out;
}

/**
 * Makes a numbered invoice or credit note all-or-nothing.
 *
 * - A document with an unticked row is skipped whole: its rows leave the list
 *   and their row numbers join the returned `skipped` set.
 * - A document with a blocked row is refused whole: its other rows become
 *   blocked too (error file, original file values) and name the bad row.
 *
 * Call it again after each step that can block a row; it changes nothing that
 * is already settled. Rows without a number stand alone.
 */
export function blockIncompleteGroups(
  rows: Row[],
  numbers: Map<number, string | undefined>,
  skipped: ReadonlySet<number>,
  fileRows: Record<string, string>[],
  refusedText: (documentNumber: string, badRow: number) => string,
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
            messages: [refusedText(n, bad.rowNumber)],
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
  mixedText: (documentNumber: string, rowNumbers: string) => string,
): Row[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const n = numbers.get(r.rowNumber);
    if (n === undefined || r.kind === "blocked") continue;
    if (typeof r.data.currencyCode !== "string" || !r.data.currencyCode)
      continue;
    groups.set(n, [...(groups.get(n) ?? []), r]);
  }
  const mixed = new Map<string, string>();
  for (const [n, members] of groups) {
    const currencies = new Set(
      members.map((m) =>
        String(
          (m as { data: Record<string, unknown> }).data.currencyCode,
        ).toUpperCase(),
      ),
    );
    if (currencies.size > 1) {
      mixed.set(n, mixedText(n, members.map((m) => m.rowNumber).join(", ")));
    }
  }
  return rows.map((r): Row => {
    const n = numbers.get(r.rowNumber);
    const text = n === undefined ? undefined : mixed.get(n);
    return text === undefined || r.kind === "blocked"
      ? r
      : {
          kind: "blocked",
          rowNumber: r.rowNumber,
          raw: fileRows[r.rowNumber - 2] ?? {},
          messages: [text],
        };
  });
}

/**
 * Refuses a whole document whose line taxes add up to more than the money
 * limit. The invoice stores that sum in one column, after its lines are saved,
 * so a sum the column cannot hold would fail the import there. Rows with no
 * document number are single-line documents: the line check covers them.
 */
export function blockOverflowingTax(
  rows: Row[],
  numbers: Map<number, string | undefined>,
  fileRows: Record<string, string>[],
  tooHighText: (documentNumber: string, max: number) => string,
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
          messages: [tooHighText(n, MONEY_MAX)],
        };
  });
}

/**
 * A function that settles the rows of an import with `blockIncompleteGroups`,
 * using the document number column of the entity (invoices and credit notes;
 * other entities have no documents, so only unticked rows leave).
 */
export function documentSettler(
  entityKey: string,
  fileRows: Record<string, string>[],
  mapping: Record<string, string | null>,
  skipped: ReadonlySet<number>,
  refusedText: (documentNumber: string, badRow: number) => string,
  mixedText: (documentNumber: string, rowNumbers: string) => string,
  taxTooHighText: (documentNumber: string, max: number) => string,
): (rows: Row[]) => Row[] {
  const numberField =
    entityKey === "invoices"
      ? "invoiceNumber"
      : entityKey === "credit-notes"
        ? "creditNoteNumber"
        : null;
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
        blockMixedCurrencies(rows, numbers, fileRows, (n, r) =>
          mixedText(label(n), r),
        ),
        numbers,
        fileRows,
        (n, max) => taxTooHighText(label(n), max),
      ),
      numbers,
      skipped,
      fileRows,
      (n, row) => refusedText(label(n), row),
    ).rows;
}
