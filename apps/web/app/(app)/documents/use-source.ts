/**
 * "Use myDATA values" needs an expense of the user's to overwrite, for a
 * received record and a transmitted one alike (a sale is matched with
 * invoices); a record whose VAT a person must decide never offers it. The
 * server checks it too.
 */
export function canUseSource(
  recordSource: string | null | undefined,
  expenseId: string | null | undefined,
  needsPerson: boolean | undefined,
): boolean {
  if (needsPerson || !expenseId) return false;
  return (
    recordSource === "mydata_received" || recordSource === "mydata_transmitted"
  );
}
