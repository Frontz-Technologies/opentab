type SaleError = {
  code: string;
  issues?: { path: string; message: string }[];
  nextActions?: string[];
};

const REASON_KEYS: Map<string, string> = new Map([
  ["changed_elsewhere", "changedElsewhere"],
  ["stale_rate", "changedElsewhere"],
  ["payment_voided", "changedElsewhere"],
  ["not_payable", "changedElsewhere"],
  ["target_state", "changedElsewhere"],
  ["exceeds_open_balance", "exceedsOpen"],
  ["over_credit", "overCredit"],
  ["void_document", "creditTargetVoid"],
  ["external_target", "issuedElsewhere"],
  ["external_document", "issuedElsewhere"],
  ["contact_mismatch", "creditOtherClient"],
  ["exchange_rate_required", "rateRequired"],
  ["exchange_rate_invalid", "rateRequired"],
  ["due_before_issue", "dueBeforeIssue"],
  ["empty_document", "noLines"],
  ["too_many_lines", "tooManyLines"],
  ["period_closed", "periodClosed"],
  ["exemption_reason_required", "exemptionReason"],
  ["quantity_not_positive", "quantityNotPositive"],
  ["replayed_draft", "savedAsDraft"],
  ["replayed_void", "alreadySavedGone"],
  ["replayed_deleted", "alreadySavedGone"],
  ["nothing_to_cancel", "nothingToCancel"],
  ["not_unclear", "nothingToDecide"],
  ["send_running", "sendRunning"],
  ["cancel_running", "cancelRunning"],
  ["mark_invalid", "markInvalid"],
  ["mark_mismatch", "markMismatch"],
  ["mark_taken", "markTaken"],
  ["mark_unverified", "markUnverified"],
  ["not_at_authority", "notAtAuthority"],
  ["lookup_failed", "lookupFailed"],
  ["too_soon", "tooSoon"],
  ["no_credentials", "noCredentials"],
  ["reference", "referenceGone"],
  ["text_invalid", "textInvalid"],
  ["too_many_decimals", "tooManyDecimals"],
  ["invalid_amount", "invalidAmount"],
  ["invalid_value", "invalidValue"],
]);

/** Maps a sale error to a stable i18n key, plus optional context fields. */
export function saleErrorKey(e: SaleError): {
  key: string;
  amount?: string;
  line?: number;
  documentId?: string;
} {
  const reason = e.issues?.find((i) => i.path === "reason")?.message;
  const amountIssue = e.issues?.find(
    (i) => i.path === "remaining" || i.path === "minimum",
  );
  let key: string;
  if (e.code === "forbidden") {
    key = reason === "demo" ? "demo" : "noPermission";
  } else if (reason !== undefined && REASON_KEYS.has(reason)) {
    key = REASON_KEYS.get(reason) as string;
  } else if (
    reason === undefined &&
    e.issues?.some((i) => i.message === "text_invalid")
  ) {
    key = "textInvalid";
  } else if (
    reason === undefined &&
    e.issues?.some((i) => i.message === "number_invalid")
  ) {
    key = "invalidAmount";
  } else if (
    e.code === "invalid_state" &&
    (e.nextActions?.includes("void_payment") ||
      e.nextActions?.includes("void_payment_invoice"))
  ) {
    key = "voidPaymentFirst";
  } else if (e.code === "not_found") {
    key = "notFound";
  } else if (e.code === "conflict" || e.code === "idempotency_mismatch") {
    key = "changedElsewhere";
  } else {
    key = "generic";
  }
  const lineIssue =
    e.issues?.find((i) => i.path === "line") ??
    e.issues?.find((i) => /^lines\.(\d+)\./.test(i.path));
  const line = lineIssue
    ? lineIssue.path === "line"
      ? Number(lineIssue.message)
      : Number(/^lines\.(\d+)\./.exec(lineIssue.path)?.[1]) + 1
    : undefined;
  const documentId = e.issues?.find((i) => i.path === "documentId")?.message;
  return {
    key,
    ...(amountIssue ? { amount: amountIssue.message } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(documentId !== undefined ? { documentId } : {}),
  };
}
