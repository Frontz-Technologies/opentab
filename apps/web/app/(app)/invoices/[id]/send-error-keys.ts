import {
  DOCUMENT_KIND_NOT_SUPPORTED_CODE,
  DOCUMENT_NOT_FOUND_CODE,
  DIRECT_SUBMISSION_DISABLED_CODE,
  DOCUMENT_NOT_SENDABLE_CODE,
  PARENT_NOT_CONFIRMED_CODE,
  SEVERAL_PARENTS_NOT_SUPPORTED_CODE,
  TAXES_NOT_SUPPORTED_CODE,
  VOIDED_DURING_SEND_CODE,
  SEND_ALREADY_CONFIRMED_CODE,
  SEND_CHECK_FAILED_CODE,
  SEND_IN_PROGRESS_CODE,
  SEND_NEEDS_CHECK_CODE,
} from "@/lib/config";

const RETRY_ERROR_KEYS = {
  [DIRECT_SUBMISSION_DISABLED_CODE]: "directSubmissionOff",
  [SEND_CHECK_FAILED_CODE]: "sendCheckFailed",
  [SEND_NEEDS_CHECK_CODE]: "sendNeedsCheck",
  [SEND_IN_PROGRESS_CODE]: "sendInProgress",
  [SEND_ALREADY_CONFIRMED_CODE]: "sendAlreadyConfirmed",
  [DOCUMENT_NOT_SENDABLE_CODE]: "sendNotAllowed",
  [DOCUMENT_NOT_FOUND_CODE]: "sendDocumentNotFound",
  [DOCUMENT_KIND_NOT_SUPPORTED_CODE]: "sendKindNotSupported",
  [TAXES_NOT_SUPPORTED_CODE]: "sendTaxesNotSupported",
  [SEVERAL_PARENTS_NOT_SUPPORTED_CODE]: "sendSeveralParents",
  [PARENT_NOT_CONFIRMED_CODE]: "sendParentNotConfirmed",
  [VOIDED_DURING_SEND_CODE]: "sendVoidedDuringSend",
} as const;

/** Message key for a Retry failure that has its own translated text. */
export function retryErrorKey(code: string | undefined) {
  return code && Object.hasOwn(RETRY_ERROR_KEYS, code)
    ? RETRY_ERROR_KEYS[code as keyof typeof RETRY_ERROR_KEYS]
    : null;
}
