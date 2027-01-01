import type { CapabilityErrorDto } from "@/lib/capabilities";
// Deep import on purpose: the index pulls server code into this client bundle.
import { DEMO_REASON } from "@/lib/permissions/demo-limits";

export { DEMO_REASON };

const KEYS: Partial<Record<CapabilityErrorDto["code"], string>> = {
  not_found: "capabilityErrors.notFound",
  conflict: "capabilityErrors.conflict",
  invalid_state: "capabilityErrors.invalidState",
  unavailable: "capabilityErrors.unavailable",
  external_failed: "capabilityErrors.externalFailed",
};

/** Issue messages and reasons that are codes, not text: the form shows the translation. */
const ISSUE_KEYS: Record<string, string> = {
  contact_name_required: "capabilityErrors.contactNameRequired",
  company_currency_locked: "capabilityErrors.currencyLocked",
  contact_has_documents: "capabilityErrors.contactHasDocuments",
  contact_payment_period_closed: "capabilityErrors.contactPaymentPeriodClosed",
  number_invalid: "capabilityErrors.numberInvalid",
  number_not_whole: "capabilityErrors.numberNotWhole",
  number_out_of_range: "capabilityErrors.numberOutOfRange",
  product_rate_category: "capabilityErrors.productRateCategory",
  name_required: "capabilityErrors.nameRequired",
  no_company_fields: "capabilityErrors.noCompanyFields",
  start_year_in_future: "capabilityErrors.startYearInFuture",
  tax_id_unreadable: "capabilityErrors.taxIdUnreadable",
  tax_id_too_long: "capabilityErrors.taxIdTooLong",
  time_zone_invalid: "capabilityErrors.timeZoneInvalid",
};

/**
 * The text for a failed capability result. `t` translates keys of the `common`
 * namespace. A refused role gets `common.noPermission`; field errors show the
 * messages of their issues.
 */
export function capabilityErrorMessage(
  error: CapabilityErrorDto,
  t: (key: string) => string,
): string {
  if (error.code === "forbidden") return forbiddenMessage(error, t);
  const reason = capabilityReason(error);
  if (reason && ISSUE_KEYS[reason]) return t(ISSUE_KEYS[reason]);
  if (error.code === "invalid_input" && error.issues?.length) {
    return error.issues
      .map((i) =>
        ISSUE_KEYS[i.message] ? t(ISSUE_KEYS[i.message]) : i.message,
      )
      .join(", ");
  }
  return t(KEYS[error.code] ?? "capabilityErrors.generic");
}

/**
 * The text for a refused capability: the demo text when the shared demo account
 * was refused, the permission text for a role without the right.
 */
export function forbiddenMessage(
  error: CapabilityErrorDto,
  t: (key: string) => string,
): string {
  return capabilityReason(error) === DEMO_REASON
    ? t("demoNotAvailable")
    : t("noPermission");
}

/**
 * The fixed reason word a handler put in the first issue (`path: "reason"`),
 * for a screen that words its own failures. Never free text.
 */
export function capabilityReason(
  error: CapabilityErrorDto,
): string | undefined {
  return error.issues?.find((i) => i.path === "reason")?.message;
}
