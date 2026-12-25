/**
 * The moment a document last changed. Every write moves it forward by at least
 * one millisecond, so two writes never share a version even inside one
 * transaction or with a clock that stands still (rule of
 * `lib/expenses/next-version.ts`).
 */
export function nextUpdatedAt(previous: Date, now: Date = new Date()): Date {
  return new Date(Math.max(now.getTime(), previous.getTime() + 1));
}

/** What an open form holds to prove it saw the latest write: `updatedAt` as milliseconds in text. */
export const versionOf = (updatedAt: Date): string =>
  String(updatedAt.getTime());
