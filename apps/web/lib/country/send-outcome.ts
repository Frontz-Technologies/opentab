import { COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS } from "@opentab/db/schema";
import { SEND_UNCLEAR_CODE } from "@opentab/country-kit";

/** What is known about a document's last send attempt. */
export type SendOutcome =
  /** Nothing was sent, or the authority refused it: nothing is left to fix. */
  | "refused"
  /** Nobody knows whether the document arrived: it may exist at the authority. */
  | "unclear"
  /** Confirmed or cancelled at the authority. */
  | "settled";

/**
 * Reads the latest submission row the way a retry does (`gateRetry` in
 * `retry-check.ts`): a failed send with no clear answer, and any send still
 * pending, count as unclear.
 */
export function sendOutcome(row: {
  status: number;
  errorCode: string | null;
  attemptCount: number;
  hasResponse: boolean;
}): SendOutcome {
  if (row.status === STATUS.CONFIRMED || row.status === STATUS.CANCELLED) {
    return "settled";
  }
  if (row.status === STATUS.FAILED || row.status === STATUS.FAILED_PERMANENT) {
    const unclear =
      row.attemptCount > 0 &&
      (row.errorCode === SEND_UNCLEAR_CODE ||
        (row.errorCode === null && !row.hasResponse));
    return unclear ? "unclear" : "refused";
  }
  return "unclear";
}

/**
 * Per integration the one attempt that says what the authority holds: a
 * confirmed one, else the newest real one. A refusal before anything was sent
 * is no attempt. Pass every attempt of one document, newest first.
 */
export function currentCopies<
  T extends { kind: string; status: number; attemptCount: number },
>(newestFirst: T[]): T[] {
  const current = new Map<string, T>();
  for (const row of newestFirst) {
    if (row.status === STATUS.FAILED && row.attemptCount === 0) continue;
    const held = current.get(row.kind);
    const wins =
      row.status === STATUS.CONFIRMED && held?.status !== STATUS.CONFIRMED;
    if (!held || wins) current.set(row.kind, row);
  }
  return [...current.values()];
}

/** The word of each stored submission status. */
export const STATUS_WORD = Object.fromEntries(
  Object.entries(STATUS).map(([word, n]) => [n, word.toLowerCase()]),
) as Record<number, string>;

/**
 * The word a list shows for a copy: its status, but `unclear` for a failed
 * send with no clear answer (`sendOutcome`). `copySql` in `lib/books/search.ts`
 * is this rule in SQL; a test holds the two equal.
 */
export function copyWordOf(status: number, unclear: boolean): string {
  return unclear ? "unclear" : (STATUS_WORD[status] ?? "unknown");
}

export function copyWord(row: Parameters<typeof sendOutcome>[0]): string {
  const failed =
    row.status === STATUS.FAILED || row.status === STATUS.FAILED_PERMANENT;
  return copyWordOf(row.status, failed && sendOutcome(row) === "unclear");
}
