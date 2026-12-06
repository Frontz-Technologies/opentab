import type { ParsedInvoice } from "./types";

export type MydataDirection = "received" | "transmitted";

/**
 * Local copy of the shape the documents module ingests (`sourceRecordSchema`),
 * kept here so this module does not depend on it.
 */
export interface MydataSourceRecord {
  source: "mydata_received" | "mydata_transmitted";
  externalRef: string;
  kind: "invoice" | "receipt" | "credit_note";
  counterpartyTaxId: string | null;
  counterpartyName: string | null;
  /** `totalGrossValue`: after withholding, never negative. */
  amount: string;
  currency: string;
  issueDate: string;
  documentNumber: string | null;
  rawPayload: ParsedInvoice;
}

/**
 * Types that give money back: the credit notes 5.1, 5.2, 11.4, 13.31 and 14.31,
 * and the POS refund receipt 8.5 (type table of the v2.0.2 spec). AADE amounts
 * are never negative.
 */
export const CREDIT_NOTE_TYPES = new Set([
  "5.1",
  "5.2",
  "8.5",
  "11.4",
  "13.31",
  "14.31",
]);

/**
 * Cuts to at most `max` UTF-16 units (what the documents schema counts), but
 * never between the two halves of a surrogate pair: a lone surrogate is not
 * valid text and the database refuses it.
 */
function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * Maps one parsed invoice to a source record. For a received document the
 * counterparty is the issuer; for a transmitted one it is the counterpart,
 * or none (a retail receipt has no counterpart). The full breakdown (net,
 * VAT, withheld) stays in `rawPayload`.
 */
export function toSourceRecord(
  invoice: ParsedInvoice,
  direction: MydataDirection,
): MydataSourceRecord {
  const party = direction === "received" ? invoice.issuer : invoice.counterpart;
  const header = invoice.invoiceHeader;
  const documentNumber = [header.series, header.aa]
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(" ");

  return {
    source: direction === "received" ? "mydata_received" : "mydata_transmitted",
    externalRef: invoice.mark,
    kind: CREDIT_NOTE_TYPES.has(header.invoiceType) ? "credit_note" : "invoice",
    counterpartyTaxId: party?.vatNumber ?? null,
    counterpartyName:
      party?.name === undefined ? null : truncate(party.name, 255),
    amount: invoice.invoiceSummary.totalGrossValue,
    currency: header.currency ?? "EUR",
    issueDate: header.issueDate,
    documentNumber:
      documentNumber === "" ? null : truncate(documentNumber, 100),
    rawPayload: invoice,
  };
}
