/**
 * The code an action returns when it refuses an invoice that was issued in
 * another system. It lives here, without imports, so client components can
 * read it without pulling in the invoicing module's PDF code.
 */
export const EXTERNAL_INVOICE_CODE = "external_invoice";

/** The same refusal for a credit note that was issued in another system. */
export const EXTERNAL_CREDIT_NOTE_CODE = "external_credit_note";
