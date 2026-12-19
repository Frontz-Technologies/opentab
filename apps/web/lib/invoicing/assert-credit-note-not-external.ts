// origin = "external" credit notes are read-only copies from another system.
// Never number, publish, send, submit, cancel, edit, delete or render a PDF.
// Actions, numbering and PDF rendering check here; tax-authority submit, the
// accountant package and the client component compare `origin` themselves.

import { EXTERNAL_CREDIT_NOTE_CODE } from "@/lib/config";

/** The code actions return, and the message of `ExternalCreditNoteError`. */
export { EXTERNAL_CREDIT_NOTE_CODE };

/** What an action returns for a credit note it must not touch. */
export const EXTERNAL_CREDIT_NOTE_REFUSAL = {
  success: false,
  error: EXTERNAL_CREDIT_NOTE_CODE,
} as const;

export class ExternalCreditNoteError extends Error {
  constructor() {
    super(EXTERNAL_CREDIT_NOTE_CODE);
    this.name = "ExternalCreditNoteError";
  }
}

export const isExternalCreditNote = (creditNote: { origin: string }): boolean =>
  creditNote.origin === "external";

/** Throws `ExternalCreditNoteError` for an external credit note. */
export function assertCreditNoteNotExternal(creditNote: {
  origin: string;
}): void {
  if (isExternalCreditNote(creditNote)) throw new ExternalCreditNoteError();
}
