/**
 * Spreadsheets run a cell starting with = + - @ tab or CR as a formula, so it
 * gets an apostrophe. Not for amounts: a negative number must stay one.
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
