/**
 * The `updatedAt` an expense takes when a write changes it. It always moves
 * forward, so an open edit form (which holds the old value) is refused as
 * changed elsewhere and reloads instead of overwriting the write.
 */
export function nextVersion(previous: Date): Date {
  return new Date(Math.max(Date.now(), previous.getTime() + 1));
}
