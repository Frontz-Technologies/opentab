// An invoice with `origin = "external"` is a read-only copy of a document that
// was issued in another system (imported from the tax authority). This app
// never numbers, publishes, sends, emails, submits, cancels or edits it, and
// never renders its own PDF of it. Every code path that does one of those
// things checks here first.

import { EXTERNAL_INVOICE_CODE } from "@/lib/config";

/** The code actions return, and the message of `ExternalInvoiceError`. */
export { EXTERNAL_INVOICE_CODE };

export class ExternalInvoiceError extends Error {
  constructor() {
    super(EXTERNAL_INVOICE_CODE);
    this.name = "ExternalInvoiceError";
  }
}

export const isExternalInvoice = (invoice: { origin: string }): boolean =>
  invoice.origin === "external";

/** Throws `ExternalInvoiceError` for an external invoice. */
export function assertNotExternal(invoice: { origin: string }): void {
  if (isExternalInvoice(invoice)) throw new ExternalInvoiceError();
}
