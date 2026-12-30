import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { Money, type ContentInput, type NewDocument } from "@/lib/books";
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
> &
  Partial<Pick<InboundDocument, "withheldAmount">>;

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

/**
 * Stated amounts with the tax the buyer withholds as a `withholding` row on the
 * first line: what is owed is lower, the cost is not.
 */
export function withWithholding(
  content: Extract<ContentInput, { mode: "recorded" }>,
  withheld: string | null | undefined,
): Extract<ContentInput, { mode: "recorded" }> {
  if (!withheld || !new Money(withheld).gt(0)) return content;
  const base = content.lines
    .reduce((sum, l) => sum.plus(l.netAmount), new Money(0))
    .toFixed(2);
  const row = {
    taxType: "withholding" as const,
    categoryCode: null,
    rate: null,
    baseAmount: base,
    amount: withheld,
  };
  const [first, ...rest] = content.lines;
  return {
    mode: "recorded",
    lines: [{ ...first, taxes: [...first.taxes, row] }, ...rest],
  };
}

/** One line of the whole amount at no VAT, stored as stated: what a later fill splits. */
function oneLine(
  name: string,
  amount: string,
): Extract<ContentInput, { mode: "recorded" }> {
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
  // A blank is no value: the table refuses an empty number.
  const stated = (value: string | null) => value?.trim() || null;
  const number = stated(record.documentNumber);
  const taxId = stated(record.counterpartyTaxId);
  const supplier = stated(record.counterpartyName) ?? taxId;
  return {
    orgId,
    kind:
      record.kind === SOURCE_RECORD_KIND.CREDIT_NOTE
        ? "supplier_credit"
        : "bill",
    ...originOf(record.source),
    contactId: facts.contactId,
    counterpartyName: supplier,
    counterpartyTaxId: taxId,
    counterpartyCountry: record.counterpartyCountry,
    number,
    issueDate: facts.issueDate,
    currencyCode: facts.currencyCode,
    exchangeRate: facts.exchangeRate,
    content:
      facts.content ??
      withWithholding(
        oneLine(supplier ?? number ?? record.kind, amount),
        // A total a person typed is what they say is owed.
        facts.amount ? null : record.withheldAmount,
      ),
  };
}
