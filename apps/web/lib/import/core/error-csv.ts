// The error file of an import. No server imports: the wizard builds it.
import type { ImportMessage, RefusedRow } from "./types";

export type ImportTranslator = (
  key: string,
  values?: Record<string, string | number>,
) => string;

/** A message as text, its column in front. */
export function wordImportMessage(
  t: ImportTranslator,
  { key, values, column }: ImportMessage,
): string {
  const text = t(key, values);
  return column === undefined ? text : `${column}: ${text}`;
}

// Prefix fields starting with = + - @ tab CR with an apostrophe so spreadsheets
// do not run them as formulas; the parser takes it off with `unescapeCell`.
function csvEscape(s: string): string {
  let v = s;
  if (v.length > 0 && /^[=+\-@\t\r]/.test(v)) {
    v = "'" + v;
  }
  if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

export const unescapeCell = (s: string): string =>
  s.replace(/^'(?=[=+\-@\t\r])/, "");

export function buildErrorCsv(
  refused: RefusedRow[],
  t: ImportTranslator,
): string {
  const allHeaders = new Set<string>();
  for (const r of refused)
    for (const k of Object.keys(r.cells)) allHeaders.add(k);
  const headers = ["row_number", "errors", ...Array.from(allHeaders)];
  const lines = [headers.map(csvEscape).join(",")];
  for (const r of refused) {
    const cells = [
      String(r.row),
      csvEscape(r.messages.map((m) => wordImportMessage(t, m)).join("; ")),
      ...Array.from(allHeaders).map((h) => csvEscape(r.cells[h] ?? "")),
    ];
    lines.push(cells.join(","));
  }
  return lines.join("\r\n");
}
