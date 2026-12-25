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

/** Send refused: the document has withholding, stamp duty, a fee or another tax the mapping cannot send. */
export const TAXES_NOT_SUPPORTED_CODE = "TAXES_NOT_SUPPORTED";

/** Send refused: a credit note against more than one invoice. */
export const SEVERAL_PARENTS_NOT_SUPPORTED_CODE =
  "SEVERAL_PARENTS_NOT_SUPPORTED";

/** Send refused: the credited invoice has no confirmed copy at this integration, so there is nothing to refer to. */
export const PARENT_NOT_CONFIRMED_CODE = "PARENT_NOT_CONFIRMED";

/** Send refused: the document is cancelled or still a draft. */
export const DOCUMENT_NOT_SENDABLE_CODE = "DOCUMENT_NOT_SENDABLE";

/** A send was confirmed for a document that was voided meanwhile: the copy exists and must be cancelled. */
export const VOIDED_DURING_SEND_CODE = "VOIDED_DURING_SEND";

/** An unclear send no later check can clear (other tax ID or account, no stored issuer, no lookup): ask the tax authority. */
export const SEND_NEEDS_CHECK_CODE = "SEND_NEEDS_CHECK";

/** A person stated that an unclear send never reached the authority (or a check found it absent): a new send may go out. */
export const SEND_ABSENT_CONFIRMED_CODE = "SEND_ABSENT_CONFIRMED";

/** A cancel refused: the MARK was stated by a person and no lookup confirmed it, so no cancel is made for it. */
export const MARK_UNVERIFIED_CODE = "MARK_UNVERIFIED";
