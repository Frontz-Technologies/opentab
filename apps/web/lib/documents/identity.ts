import {
  INBOUND_DOCUMENT_SOURCE,
  type Expense,
  type InboundDocument,
} from "@opentab/db/schema";
import { normalizeDocumentNumber } from "@/lib/books";
import type { DocumentIdentity } from "./reconcile-types";
import { documentTaxIdKey } from "./tax-id-key";
import { SOURCE_RECORD_KIND } from "./types";

export const money = (v: string) => Math.abs(Number(v)).toFixed(2);

export interface IdentityFields {
  direction: DocumentIdentity["direction"];
  docType?: DocumentIdentity["docType"];
  partyTaxId?: string | null;
  /** The country the party's tax ID belongs to, where one is stated. */
  partyCountry?: string | null;
  partyName?: string | null;
  number?: string | null;
  issueDate?: string | null;
  currency?: string | null;
  amount?: string | null;
  bookedVat?: string | null;
  sourceUid?: string | null;
  sourceMark?: string | null;
}

/** Identity of a stored source record, from its stored columns only. */
export function identityOfRow(row: InboundDocument): DocumentIdentity {
  const amount =
    row.reviewReason !== null || row.amount === null ? null : money(row.amount);
  const withheld = row.withheldAmount;
  const amountAfterWithholding =
    amount !== null &&
    withheld !== null &&
    Number(withheld) > 0 &&
    Number(amount) - Number(withheld) >= 0
      ? (Number(amount) - Number(withheld)).toFixed(2)
      : null;

  return {
    direction: row.direction,
    docType:
      row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE ? "credit_note" : "invoice",
    // Stored as `documentTaxIdKey`; `reconcileDocument` keys it again for the org.
    partyTaxId: row.counterpartyTaxId ?? "",
    partyName: row.counterpartyName ?? "",
    numberText: row.documentNumber ?? row.bareNumber ?? "",
    number:
      row.documentNumberNormalized ??
      (row.bareNumber ? normalizeDocumentNumber(row.bareNumber) : ""),
    bareNumber: row.bareNumber ? normalizeDocumentNumber(row.bareNumber) : "",
    issueDate: row.issueDate,
    currency: row.currency?.toUpperCase() ?? null,
    amount,
    amountAfterWithholding,
    bookedVat: row.bookedVat === null ? null : money(row.bookedVat),
    sourceUid: row.sourceUid,
    // A mail record's reference is a message id, not a tax-office MARK.
    sourceMark:
      row.source === INBOUND_DOCUMENT_SOURCE.MAILBOX ? null : row.externalRef,
    reviewReason: row.reviewReason,
    rowId: row.id,
  };
}

/** Identity of an existing expense; a negative total is a credit note, compared unsigned. */
export function identityOfExpense(
  e: Pick<
    Expense,
    | "contactName"
    | "contactVatNumber"
    | "supplierInvoiceNumber"
    | "expenseDate"
    | "currencyCode"
    | "total"
    | "taxAmount"
  >,
  orgCountryCode: string | null | undefined,
): DocumentIdentity {
  const number = normalizeDocumentNumber(e.supplierInvoiceNumber ?? "");
  return {
    direction: "purchase",
    docType: Number(e.total) < 0 ? "credit_note" : "invoice",
    partyTaxId: documentTaxIdKey(
      e.contactVatNumber ?? "",
      null,
      orgCountryCode,
    ),
    partyName: e.contactName ?? "",
    number,
    numberText: e.supplierInvoiceNumber ?? "",
    bareNumber: number,
    issueDate: e.expenseDate,
    currency: e.currencyCode.toUpperCase(),
    amount: money(e.total),
    bookedVat: money(e.taxAmount),
  };
}

/** Identity from loose fields (a form or a CSV row), normalised like stored rows. */
export function identityFromFields(
  f: IdentityFields,
  orgCountryCode?: string | null,
): DocumentIdentity {
  const number = normalizeDocumentNumber(f.number ?? "");
  return {
    direction: f.direction,
    docType: f.docType ?? "invoice",
    partyTaxId: documentTaxIdKey(
      f.partyTaxId ?? "",
      f.partyCountry,
      orgCountryCode,
    ),
    partyName: f.partyName ?? "",
    number,
    numberText: f.number ?? "",
    bareNumber: number,
    issueDate: f.issueDate ?? null,
    currency: f.currency?.toUpperCase() ?? null,
    amount: f.amount ? money(f.amount) : null,
    bookedVat: f.bookedVat ? money(f.bookedVat) : null,
    sourceUid: f.sourceUid ?? null,
    sourceMark: f.sourceMark ?? null,
  };
}
