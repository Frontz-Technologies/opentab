/**
 * True when the record states no VAT, or the expense books it within a cent.
 * Unsigned: a credit note's negative VAT is compared by size.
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
