/** Retry stopped: the check whether the invoice was already sent failed. */
export const SEND_CHECK_FAILED_CODE = "SEND_CHECK_FAILED";

/** Send refused: the invoice already has a confirmed submission. */
export const SEND_ALREADY_CONFIRMED_CODE = "SEND_ALREADY_CONFIRMED";

/** Retry refused: another send of this invoice is running. */
export const SEND_IN_PROGRESS_CODE = "SEND_IN_PROGRESS";

/** Send refused: the document is cancelled or still a draft. */
export const DOCUMENT_NOT_SENDABLE_CODE = "DOCUMENT_NOT_SENDABLE";
