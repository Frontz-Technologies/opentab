/**
 * Whether a draft booked next to a suggestion card is still exactly as the
 * engine made it: not saved since (`updatedAt` is the value stored on the card
 * right after the insert), the card's record is its only linked record, and
 * every file on it came from that record. Category, description and the like
 * are not tested: the engine fills them without moving `updatedAt`.
 */
export function isUntouchedDraft(
  e: { updatedAt: Date },
  draftUpdatedAt: string | null,
  linked: { rowIds: string[]; attachmentRowIds: (string | null)[] },
  rowId: string,
): boolean {
  const stored = draftUpdatedAt === null ? NaN : Date.parse(draftUpdatedAt);
  return (
    e.updatedAt.getTime() === stored &&
    linked.rowIds.length === 1 &&
    linked.rowIds[0] === rowId &&
    linked.attachmentRowIds.every((id) => id === rowId)
  );
}
