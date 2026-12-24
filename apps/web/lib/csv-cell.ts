/**
 * One text cell of a CSV export. Spreadsheets run a cell that starts with
 * = + - @ tab or CR as a formula, so it gets an apostrophe in front. Fields
 * with , " CR or LF are quoted and internal " doubled. Not for amounts: a
 * negative number must stay a number.
 */
export function csvCell(value: string): string {
  let v = value;
  if (v.length > 0 && /^[=+\-@\t\r]/.test(v)) {
    v = "'" + v;
  }
  if (/[,"\r\n]/.test(v)) {
    return `"${v.replace(/"/g, '""')}"`;
  }
  return v;
}
