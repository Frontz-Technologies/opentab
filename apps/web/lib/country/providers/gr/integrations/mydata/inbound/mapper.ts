import { canonicalTaxId, taxIdText } from "@/lib/contacts";
import { documentTaxIdKey, type SourceReviewReason } from "@/lib/inbox";
import { isPurchase, readAmounts, type MydataDirection } from "./interpret";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { MYDATA_CURRENCY } from "@opentab/country-gr/mydata";
import type { InboxCreditParkReason } from "@opentab/db/schema";
import { recordPaidOnSpot } from "./document-policy";
import { creditParkReason } from "./park-reason";

export type { MydataDirection };

/**
 * Local copy of the shape the inbox module ingests (`sourceRecordSchema`),
 * kept here so this module does not depend on it.
 */
export interface MydataSourceRecord {
  source: "mydata_received" | "mydata_transmitted";
  externalRef: string;
  /** Purchase: the business is the buyer (every received document, and a transmitted type with a purchase VAT rule: 13.x, 14.1-14.4, 14.30, 14.31, 16.1). Sale: any other transmitted one, 14.5 included. */
  direction: "purchase" | "sale";
  /** AADE's UID string for the document, as sent; null when the record has none. */
  sourceUid: string | null;
  /** The `aa` number alone, without the series; null when empty. */
  bareNumber: string | null;
  /** `totalWithheldAmount` as printed, "0.00" when nothing is withheld. Unsigned. */
  withheldAmount: string | null;
  kind: "invoice" | "receipt" | "credit_note";
  counterpartyTaxId: string | null;
  counterpartyName: string | null;
  /** ISO 3166-1 alpha-2 of the other party; null when it is not sent. */
  counterpartyCountry: string | null;
  /**
   * Document cost: totalGrossValue plus withheld tax, never negative. Withheld
   * tax goes to the tax office, so it does not lower the cost. With
   * reviewReason set it is the source total, for display only.
   */
  amount: string;
  /** `totalGrossValue` as printed, whatever the direction. Unsigned. */
  sourceGrossAmount: string;
  /** VAT the buyer accounts for on a reverse-charge purchase; null otherwise. Unsigned. */
  selfAssessedVat: string | null;
  /** The VAT the document books (input or output by direction); null when not stated. Unsigned. */
  bookedVat: string | null;
  /** Why a purchase is left to a person; null when `amount` is comparable. */
  reviewReason: SourceReviewReason | null;
  currency: string;
  issueDate: string;
  paidOnSpot: boolean | null;
  creditParkReason: InboxCreditParkReason | null;
  documentNumber: string | null;
  rawPayload: ParsedInvoice;
}

/**
 * Types that give money back, per the v2.0.2 spec type table. AADE amounts are
 * never negative.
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
 * Cuts to max UTF-16 units, never between surrogate halves: a lone surrogate is
 * invalid text and the database refuses it.
 */
function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * Control characters become a space: the inbox module rejects them, which
 * would lose the whole record.
 */
function cleanText(value: string, max: number): string {
  return truncate(value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim(), max);
}

/**
 * The tax ID of the other party. A foreign party carries its country's prefix,
 * the way older documents wrote it; a Greek party keeps the number as sent.
 * A sale differs: it is matched against `document` rows keyed by
 * `documentTaxIdKey`, which keeps the prefix of a party outside the EU too
 * ("US123456789"), so the sale stores that key; a purchase keeps the prefix
 * text, as booked expenses store it.
 */
function partyTaxIdText(party: ParsedInvoice["issuer"], sale: boolean): string {
  const sent = party?.vatNumber ? cleanText(party.vatNumber, 50) : "";
  if (!sent || !party || party.country === "GR") return sent;
  if (sale && canonicalTaxId(sent, party.country, "GR") !== null) {
    return cleanText(documentTaxIdKey(sent, party.country, "GR"), 50);
  }
  return cleanText(taxIdText(sent, party.country, "GR"), 50);
}

/**
 * Counterparty is the issuer when received, the counterpart when transmitted. A
 * transmitted purchase names its issuer, the supplier. The full breakdown (net,
 * VAT, withheld) stays in rawPayload.
 */
export function toSourceRecord(
  invoice: ParsedInvoice,
  direction: MydataDirection,
): MydataSourceRecord {
  const header = invoice.invoiceHeader;
  const purchase = isPurchase(invoice, direction);
  const sale = direction === "transmitted" && !purchase;
  const party =
    direction === "received" || purchase ? invoice.issuer : invoice.counterpart;
  const documentNumber = cleanText(
    [header.series, header.aa]
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .join(" "),
    100,
  );
  const bareNumber = cleanText(header.aa, 100);
  const sourceUid = cleanText(invoice.uid ?? "", 100);
  const name = party?.name === undefined ? "" : cleanText(party.name, 255);
  const taxId = partyTaxIdText(party, sale);

  return {
    source: direction === "received" ? "mydata_received" : "mydata_transmitted",
    externalRef: invoice.mark,
    direction: sale ? "sale" : "purchase",
    sourceUid: sourceUid === "" ? null : sourceUid,
    bareNumber: bareNumber === "" ? null : bareNumber,
    withheldAmount: invoice.invoiceSummary.totalWithheldAmount,
    kind: CREDIT_NOTE_TYPES.has(header.invoiceType) ? "credit_note" : "invoice",
    counterpartyTaxId: taxId === "" ? null : taxId,
    counterpartyName: name === "" ? null : name,
    counterpartyCountry: /^[A-Z]{2}$/.test(party?.country ?? "")
      ? party!.country
      : null,
    ...readAmounts(invoice, direction),
    currency: header.currency ?? MYDATA_CURRENCY,
    issueDate: header.issueDate,
    paidOnSpot: recordPaidOnSpot(invoice),
    creditParkReason: creditParkReason(invoice, direction),
    documentNumber: documentNumber === "" ? null : documentNumber,
    rawPayload: invoice,
  };
}
