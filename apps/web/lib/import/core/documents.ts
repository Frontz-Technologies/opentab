import type { RowResult } from "./types";

type Row = RowResult<Record<string, unknown>>;

/**
 * The document number of each file row, by row number (header is line 1).
 * Rows without a number are not part of any document and map to undefined.
 */
export function documentNumbers(
  fileRows: Record<string, string>[],
  mapping: Record<string, string | null>,
  numberField: string,
): Map<number, string | undefined> {
  const header = Object.entries(mapping).find(
    ([, f]) => f === numberField,
  )?.[0];
  const out = new Map<number, string | undefined>();
  fileRows.forEach((raw, i) => {
    const value = header ? raw[header] : undefined;
    out.set(i + 2, value ? value : undefined);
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
  return (rows) =>
    blockIncompleteGroups(rows, numbers, skipped, fileRows, refusedText).rows;
}
