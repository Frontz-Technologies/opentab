/**
 * Whether a draft booked next to a suggestion card is still exactly as the
 * engine made it: not saved since (`updatedAt` is the value stored on the card
 * right after the insert), the card's record is among its linked records, and
 * every file on it came from one of them (a user's file is not). A typed
 * expense has no record (`rowId` null): it is untouched while no record is
 * linked to it, and its files are the user's own. Fields are not compared: a
 * write that moves `updatedAt`, a person's save or a link that fills empty
 * fields, makes the draft count as touched.
 */
export function isUntouchedDraft(
  e: { updatedAt: Date },
  draftUpdatedAt: string | null,
  linked: { rowIds: string[]; attachmentRowIds: (string | null)[] },
  rowId: string | null,
): boolean {
  const stored = draftUpdatedAt === null ? NaN : Date.parse(draftUpdatedAt);
  return (
    e.updatedAt.getTime() === stored &&
    (rowId === null
      ? linked.rowIds.length === 0
      : linked.rowIds.includes(rowId) &&
        linked.attachmentRowIds.every(
          (id) => id !== null && linked.rowIds.includes(id),
        ))
  );
}
