/**
 * True when the record states no VAT, or the expense books it within a cent
 * (unsigned: a credit note's negative VAT is compared by size). The one rule
 * for a link by number and for "Use myDATA values".
 */
export function bookedVatAgrees(
  row: { bookedVat: string | null },
  expense: { taxAmount: string },
): boolean {
  return (
    row.bookedVat === null ||
    Math.abs(Number(row.bookedVat) - Math.abs(Number(expense.taxAmount))) <
      0.015
  );
}
