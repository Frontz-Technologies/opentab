import { InvalidContentError } from "./errors";

/** The next change time: always at least 1 ms later, so two writes never share a version. */
export function nextUpdatedAt(previous: Date, now: Date = new Date()): Date {
  return new Date(Math.max(now.getTime(), previous.getTime() + 1));
}

/** What an open form holds to prove it saw the latest write: `updatedAt` as milliseconds in text. */
export const versionOf = (updatedAt: Date): string =>
  String(updatedAt.getTime());

/** The version the caller read must still be the stored one; absent: no check. */
export function assertVersion(
  doc: { updatedAt: Date },
  version?: string,
): void {
  if (version !== undefined && version !== versionOf(doc.updatedAt)) {
    throw new InvalidContentError(
      "changed_elsewhere",
      "The document changed since it was read",
    );
  }
}
