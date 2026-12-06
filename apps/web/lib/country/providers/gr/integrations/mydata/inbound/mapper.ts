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

/** Credit-note types: 5.1, 5.2 and 11.4. AADE amounts are never negative. */
const CREDIT_NOTE_TYPES = new Set(["5.1", "5.2", "11.4"]);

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
    counterpartyName: party?.name?.slice(0, 255) ?? null,
    amount: invoice.invoiceSummary.totalGrossValue,
    currency: header.currency ?? "EUR",
    issueDate: header.issueDate,
    documentNumber: documentNumber === "" ? null : documentNumber.slice(0, 100),
    rawPayload: invoice,
  };
}
