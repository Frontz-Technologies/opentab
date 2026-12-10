/** Retry stopped: the check whether the invoice was already sent failed. */
export const SEND_CHECK_FAILED_CODE = "SEND_CHECK_FAILED";

/** Retry refused: the invoice is already confirmed. */
export const SEND_ALREADY_CONFIRMED_CODE = "SEND_ALREADY_CONFIRMED";

/** Retry refused: another send of this invoice is running. */
export const SEND_IN_PROGRESS_CODE = "SEND_IN_PROGRESS";
