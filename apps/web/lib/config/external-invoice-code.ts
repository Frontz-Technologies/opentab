/**
 * Returned by actions that refuse an invoice issued in another system. Kept
 * import-free so client components can read it without the invoicing module's
 * PDF code.
 */
export const EXTERNAL_INVOICE_CODE = "external_invoice";

/** The same refusal for a credit note that was issued in another system. */
export const EXTERNAL_CREDIT_NOTE_CODE = "external_credit_note";

/** Returned when saving an invoice failed and nothing was written. */
export const INVOICE_SAVE_FAILED_CODE = "invoice_save_failed";

/** Returned when the exchange rate for the currency could not be fetched. */
export const RATE_UNAVAILABLE_CODE = "rate_unavailable";
