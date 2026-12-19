/**
 * The rule for which saved expense lines keep their stored amounts. Shared by
 * update-expense.ts and the edit form so both totals match.
 */

interface Amounts {
  quantity: string;
  unitPrice: string;
  taxRate: string;
}

/**
 * Maps each sent line to the stored line it stands for, by id. A missing,
 * unknown, or already-used id counts as new (undefined).
 */
export function matchStoredLines<S extends { id: string }>(
  sent: Array<{ id?: string }>,
  stored: S[],
): Array<S | undefined> {
  const byId = new Map(stored.map((line) => [line.id, line]));
  return sent.map((item) => {
    const was = item.id ? byId.get(item.id) : undefined;
    if (was) byId.delete(was.id);
    return was;
  });
}

/**
 * Totals the lines once saved and whether any amount changed. A kept line
 * counts with its stored amount; others with the form's amount.
 */
export function savedLineTotal<
  L extends Amounts & { id: string; lineTotal: string; taxAmount: string },
>(
  items: L[],
  initial: L[],
  sameTaxMode: boolean,
): { totalCents: number; taxCents: number; edited: boolean } {
  const matched = matchStoredLines(items, initial);
  let totalCents = 0;
  let taxCents = 0;
  let edited = !sameTaxMode || items.length !== initial.length;
  items.forEach((item, i) => {
    const was = matched[i];
    const kept = keepsStoredAmounts(item, was, sameTaxMode);
    if (!kept) edited = true;
    const line = kept && was ? was : item;
    totalCents += Math.round(Number(line.lineTotal) * 100);
    taxCents += Math.round(Number(line.taxAmount) * 100);
  });
  return { totalCents, taxCents, edited };
}

/**
 * True when the sent line is unchanged from its stored line and tax mode.
 * Stored amounts may not recompute exactly, e.g. a received document total.
 */
export function keepsStoredAmounts(
  item: Amounts,
  was: Amounts | undefined,
  sameTaxMode: boolean,
): boolean {
  return (
    sameTaxMode &&
    was !== undefined &&
    Number(item.quantity) === Number(was.quantity) &&
    Number(item.unitPrice) === Number(was.unitPrice) &&
    Number(item.taxRate) === Number(was.taxRate)
  );
}
