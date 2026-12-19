/**
 * Timestamp for a write that changes an expense; always moves forward. An open
 * edit form with the old value is refused as changed elsewhere.
 */
export function nextVersion(previous: Date): Date {
  return new Date(Math.max(Date.now(), previous.getTime() + 1));
}
