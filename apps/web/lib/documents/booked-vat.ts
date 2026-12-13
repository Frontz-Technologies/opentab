/**
 * A record that states the VAT its expense books (`bookedVat`) agrees with an
 * expense that books the same, within a cent. Not stated: nothing to compare.
 * The one rule for a link by number and for "Use myDATA values". `bookedVat`
 * is unsigned, so a credit note's negative expense VAT is compared by size.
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
