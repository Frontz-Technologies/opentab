import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import type { ContentInput, NewDocument } from "@/lib/books";
import { SOURCE_RECORD_KIND } from "./types";

/** The integration that sent a record of each source; a mailed file has none. */
const INTEGRATION_OF: Record<string, string> = {
  [INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED]: "mydata",
  [INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED]: "mydata",
};

function originOf(source: string) {
  if (source === INBOUND_DOCUMENT_SOURCE.MAILBOX) {
    return { origin: "mailbox" as const };
  }
  const integration = INTEGRATION_OF[source];
  if (!integration) throw new Error(`No bill comes from source ${source}`);
  return { origin: "integration" as const, integration };
}

/** The fields of a source record a bill is made from. */
export type BillRecord = Pick<
  InboundDocument,
  | "source"
  | "kind"
  | "amount"
  | "documentNumber"
  | "counterpartyName"
  | "counterpartyTaxId"
  | "counterpartyCountry"
>;

/** What the record does not say itself; the caller reads it before the write. */
export interface BillFacts {
  issueDate: string;
  /** The record's currency, else the organisation's own. */
  currencyCode: string;
  /** To the organisation's currency on the issue date; null when it is that currency. */
  exchangeRate: string | null;
  contactId: string | null;
  /** The amount to book when the record has none a person accepts, e.g. a typed total. */
  amount?: string;
  /** The source's own lines and VAT; without them one line at no VAT. */
  content?: ContentInput;
}

/** One line of the whole amount at no VAT, stored as stated: what a later fill splits. */
function oneLine(name: string, amount: string): ContentInput {
  return {
    mode: "recorded",
    lines: [
      {
        name,
        quantity: "1",
        unitPrice: amount,
        netAmount: amount,
        taxes: [
          {
            taxType: "vat",
            categoryCode: "Z",
            rate: "0.00",
            baseAmount: amount,
            amount: "0.00",
          },
        ],
      },
    ],
  };
}

/**
 * The bill (or supplier credit) of a source record. Amounts stay positive, the
 * kind carries the sign. A record with a tax ID but no name names its supplier
 * by the tax ID; one with neither has no supplier, and the books refuse it
 * unless it is paid.
 */
export function billFromRecord(
  orgId: string,
  record: BillRecord,
  facts: BillFacts,
): NewDocument {
  const amount = facts.amount ?? record.amount;
  if (!amount) throw new Error("A bill needs the amount of its record");
  const supplier = record.counterpartyName ?? record.counterpartyTaxId;
  return {
    orgId,
    kind:
      record.kind === SOURCE_RECORD_KIND.CREDIT_NOTE
        ? "supplier_credit"
        : "bill",
    ...originOf(record.source),
    contactId: facts.contactId,
    counterpartyName: supplier,
    counterpartyTaxId: record.counterpartyTaxId,
    counterpartyCountry: record.counterpartyCountry,
    number: record.documentNumber,
    issueDate: facts.issueDate,
    currencyCode: facts.currencyCode,
    exchangeRate: facts.exchangeRate,
    content:
      facts.content ??
      oneLine(supplier ?? record.documentNumber ?? record.kind, amount),
  };
}
