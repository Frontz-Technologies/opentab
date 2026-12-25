/** Retry stopped: the check whether the invoice was already sent failed. */
export const SEND_CHECK_FAILED_CODE = "SEND_CHECK_FAILED";

/** Send refused: the invoice already has a confirmed submission. */
export const SEND_ALREADY_CONFIRMED_CODE = "SEND_ALREADY_CONFIRMED";

/** Retry refused: another send of this invoice is running. */
export const SEND_IN_PROGRESS_CODE = "SEND_IN_PROGRESS";

/** The document does not exist in this organisation. */
export const DOCUMENT_NOT_FOUND_CODE = "DOCUMENT_NOT_FOUND";

/** Send refused: the document kind (debit note, quote, bill) is not sent to an integration. */
export const DOCUMENT_KIND_NOT_SUPPORTED_CODE = "DOCUMENT_KIND_NOT_SUPPORTED";

/** Send refused: the document is cancelled or still a draft. */
export const DOCUMENT_NOT_SENDABLE_CODE = "DOCUMENT_NOT_SENDABLE";
