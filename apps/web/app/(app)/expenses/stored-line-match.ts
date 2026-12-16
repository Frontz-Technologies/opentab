/**
 * The rule that decides which saved expense lines keep their stored amounts.
 * The server (`update-expense.ts`) and the edit form both use it, so the total
 * the form shows is the total the server saves.
 */

interface Amounts {
  quantity: string;
  unitPrice: string;
  taxRate: string;
}

/**
 * The stored line each sent line stands for, by id. A line without an id, with
 * an id that is not one of `stored`, or with an id an earlier line already
 * used counts as new (undefined).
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
 * What the lines add up to once saved, and whether any amount changed. The
 * form shows this total and the server saves it: a kept line counts with its
 * stored amount, every other line with the amount the form computed.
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
 * True when the sent line is its stored line, unchanged, under an unchanged
 * tax mode. Such a line keeps its stored amounts, which may not recompute
 * exactly (for example after they were set to a received document's total).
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
