/**
 * Returned by actions that refuse an invoice issued in another system. Kept
 * import-free so client components can read it without the invoicing module's
 * PDF code.
 */
export const EXTERNAL_INVOICE_CODE = "external_invoice";

/** The same refusal for a credit note that was issued in another system. */
export const EXTERNAL_CREDIT_NOTE_CODE = "external_credit_note";
