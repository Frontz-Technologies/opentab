// origin = "external" invoices are read-only copies from another system. Never
// number, publish, send, email, submit, cancel, edit, or render a PDF. Every
// code path that does one of those checks here first.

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
