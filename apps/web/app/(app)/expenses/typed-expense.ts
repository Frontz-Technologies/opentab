import { identityFromFields, type DocumentIdentity } from "@/lib/documents";

/** What the engine compares for an expense a person typed, before any write. */
export interface TypedFields {
  /** Name and tax ID as the form sent them. */
  contactName: string;
  contactVatNumber: string;
  /** The saved contact the form named, when there is one. */
  contact: {
    displayName: string | null;
    vatNumber: string | null;
    countryCode?: string | null;
  } | null;
  supplierInvoiceNumber: string;
  expenseDate: string | null;
  currencyCode: string;
  /** Null when the form has no lines yet. */
  total: string | null;
  taxAmount: string | null;
}

/**
 * The identity of a typed expense: the one rule for the save and for the check
 * of a receipt that was just read, so both judge the same document.
 */
export function identityOfTyped(
  f: TypedFields,
  countryCode: string | null,
): DocumentIdentity {
  return identityFromFields(
    {
      direction: "purchase",
      docType: Number(f.total) < 0 ? "credit_note" : "invoice",
      partyTaxId: f.contactVatNumber || f.contact?.vatNumber,
      partyCountry: f.contact?.countryCode,
      partyName: f.contactName || f.contact?.displayName,
      number: f.supplierInvoiceNumber,
      issueDate: f.expenseDate,
      currency: f.currencyCode,
      amount: f.total,
      bookedVat: f.taxAmount,
    },
    countryCode,
  );
}
