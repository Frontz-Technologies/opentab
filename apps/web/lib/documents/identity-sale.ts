import { money } from "./identity";
import { normalizeDocumentNumber } from "./normalize-number";
import type { DocType, DocumentIdentity } from "./reconcile-types";
import { documentTaxIdKey } from "./tax-id-key";

/** What an invoice or credit note stores that the engine compares. */
export interface SaleFields {
  number: string | null;
  contactVatNumber: string | null;
  /** The country a document of `document` states beside the number; absent on the old tables. */
  contactCountry?: string | null;
  contactName: string | null;
  issueDate: string;
  currencyCode: string;
  total: string;
  taxAmount: string;
  cancelled: boolean;
}

/**
 * Identity of an existing invoice or credit note, from its stored columns.
 * Amounts are unsigned: a stored credit note total of -50.00 equals 50.00.
 */
export function identityOfSale(
  docType: DocType,
  s: SaleFields,
  orgCountryCode: string | null | undefined,
): DocumentIdentity {
  const number = normalizeDocumentNumber(s.number ?? "");
  return {
    direction: "sale",
    docType,
    partyTaxId: documentTaxIdKey(
      s.contactVatNumber ?? "",
      s.contactCountry,
      orgCountryCode,
    ),
    partyName: s.contactName ?? "",
    number,
    numberText: s.number ?? "",
    bareNumber: number,
    issueDate: s.issueDate,
    currency: s.currencyCode.toUpperCase(),
    amount: money(s.total),
    bookedVat: money(s.taxAmount),
    cancelled: s.cancelled,
  };
}
