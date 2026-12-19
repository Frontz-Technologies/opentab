/**
 * True when a draft is exactly as the engine made it: unsaved since insert, its
 * record linked, all files engine-made. Typed expenses (rowId null) are
 * untouched while no record is linked. Fields are not compared.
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
