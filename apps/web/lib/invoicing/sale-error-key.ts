type SaleError = {
  code: string;
  issues?: { path: string; message: string }[];
  nextActions?: string[];
};

const REASON_KEYS: Map<string, string> = new Map([
  ["busy", "busy"],
  ["changed_elsewhere", "changedElsewhere"],
  ["stale_rate", "changedElsewhere"],
  ["payment_voided", "changedElsewhere"],
  ["not_payable", "changedElsewhere"],
  ["target_state", "changedElsewhere"],
  ["exceeds_open_balance", "exceedsOpen"],
  ["over_credit", "overCredit"],
  ["credit_empty", "creditEmpty"],
  ["total_below_committed", "totalBelowCommitted"],
  ["currency_locked", "currencyLocked"],
  ["void_document", "creditTargetVoid"],
  ["external_target", "issuedElsewhere"],
  ["external_document", "issuedElsewhere"],
  ["contact_mismatch", "creditOtherClient"],
  ["exchange_rate_required", "rateRequired"],
  ["exchange_rate_invalid", "rateInvalid"],
  ["due_before_issue", "dueBeforeIssue"],
  ["valid_until_before_issue", "validBeforeIssue"],
  ["empty_document", "noLines"],
  ["too_many_lines", "tooManyLines"],
  ["period_closed", "periodClosed"],
  ["payment_period_closed", "paymentPeriodClosed"],
  ["exemption_reason_required", "exemptionReason"],
  ["exemption_reason_unknown", "exemptionUnknown"],
  ["exemption_reason_not_allowed", "exemptionNotAllowed"],
  ["quantity_not_positive", "quantityNotPositive"],
  ["quote_rate_outdated", "quoteRateOutdated"],
  ["already_restored_invoice", "alreadyRestored"],
  ["already_restored_credit_note", "alreadyRestoredCreditNote"],
  ["already_restored_quote", "alreadyRestoredQuote"],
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
  ["line_too_large", "lineTooLarge"],
  ["total_too_large", "totalTooLarge"],
  ["supplier_required", "supplierRequired"],
  ["unreadable_tax_id", "unreadableTaxId"],
  ["zero_total", "zeroTotal"],
  ["inbox_zero_total", "inboxZeroTotal"],
  ["several_payments", "severalPayments"],
  ["amount_locked", "amountLocked"],
  ["source_file_locked", "sourceFileLocked"],
  ["file_in_use", "fileInUse"],
  ["file_gone", "fileGone"],
  ["file_empty", "fileEmpty"],
  ["file_too_large", "fileTooLarge"],
  ["file_type", "fileType"],
  ["too_many_files", "tooManyFiles"],
  ["already_attached", "alreadyAttached"],
  ["waits_in_inbox", "waitsInInbox"],
  ["waits_as_credit_note", "waitsAsCreditNote"],
  ["demo_storage", "demoStorage"],
  ["upload_failed", "uploadFailed"],
  ["recorded_amounts", "recordedAmounts"],
]);

/** What must be undone first, by the call a refusal offers; the first match wins. */
const FIRST_STEPS = [
  ["void_payment", "voidPaymentFirst"],
  ["void_payment_invoice", "voidPaymentFirst"],
  ["void_credit_note", "voidCreditFirst"],
  ["void_supplier_credit", "voidSupplierCreditFirst"],
] as const;

type Issues = SaleError["issues"];

/** A refusal by the input schema has no reason, only the message of the field. */
function schemaKey(issues: Issues): string | undefined {
  if (issues?.some((i) => i.message === "text_invalid")) return "textInvalid";
  if (issues?.some((i) => i.message === "number_invalid"))
    return "invalidAmount";
  if (issues?.some((i) => i.message === "text_too_long")) return "entryTooLong";
  if (issues?.some((i) => i.message === "contact_name_required"))
    return "contactNameRequired";
  if (issues?.some((i) => /^tax_id_(unreadable|too_long)$/.test(i.message)))
    return "unreadableTaxId";
  return undefined;
}

/** The line at fault, counted from 1: named by `line`, or by a `lines.<index>.` path. */
function lineOf(issues: Issues): number | undefined {
  const named = issues?.find((i) => i.path === "line");
  if (named) return Number(named.message);
  for (const i of issues ?? []) {
    const index = /^lines\.(\d+)\./.exec(i.path)?.[1];
    if (index !== undefined) return Number(index) + 1;
  }
  return undefined;
}

function keyOf(e: SaleError, reason: string | undefined): string {
  if (e.code === "forbidden")
    return reason === "demo" ? "demo" : "noPermission";
  if (reason !== undefined && REASON_KEYS.has(reason)) {
    return REASON_KEYS.get(reason) as string;
  }
  const fromSchema = reason === undefined ? schemaKey(e.issues) : undefined;
  if (fromSchema) return fromSchema;
  const first =
    e.code === "invalid_state" &&
    FIRST_STEPS.find(([action]) => e.nextActions?.includes(action));
  if (first) return first[1];
  if (e.code === "not_found") return "notFound";
  if (e.code === "conflict" || e.code === "idempotency_mismatch") {
    return "changedElsewhere";
  }
  return "generic";
}

/** What the text names: the amount, the line at fault, the document already saved. */
function contextOf(issues: Issues) {
  const amount = issues?.find(
    (i) => i.path === "remaining" || i.path === "minimum",
  )?.message;
  const line = lineOf(issues);
  const documentId = issues?.find((i) => i.path === "documentId")?.message;
  const inboxId = issues?.find((i) => i.path === "inboxId")?.message;
  const start = issues?.find((i) => i.path === "periodStart")?.message;
  const end = issues?.find((i) => i.path === "periodEnd")?.message;
  return {
    ...(start !== undefined && end !== undefined && { start, end }),
    ...(amount !== undefined && { amount }),
    ...(line !== undefined && { line }),
    ...(documentId !== undefined && { documentId }),
    ...(inboxId !== undefined && { inboxId }),
  };
}

/** Maps a sale error to a stable i18n key, plus optional context fields. */
export function saleErrorKey(e: SaleError): {
  key: string;
  amount?: string;
  line?: number;
  documentId?: string;
  /** The inbox item a waiting file belongs to. */
  inboxId?: string;
  /** The closed period, as YYYY-MM-DD until the action formats it. */
  start?: string;
  end?: string;
} {
  const reason = e.issues?.find((i) => i.path === "reason")?.message;
  return { key: keyOf(e, reason), ...contextOf(e.issues) };
}

/** Texts of a sale that name its client or invoice, and the expense's own. */
export const PURCHASE_KEYS: Readonly<Record<string, string>> = {
  overCredit: "overCreditExpense",
  creditOtherClient: "creditOtherSupplier",
  voidPaymentFirst: "voidPaymentFirstExpense",
};

/** `saleErrorKey` for a refusal of an expense or a supplier credit. */
export function purchaseErrorKey(
  e: SaleError,
): ReturnType<typeof saleErrorKey> {
  const found = saleErrorKey(e);
  return { ...found, key: PURCHASE_KEYS[found.key] ?? found.key };
}
