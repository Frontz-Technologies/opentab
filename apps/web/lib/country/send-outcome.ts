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
