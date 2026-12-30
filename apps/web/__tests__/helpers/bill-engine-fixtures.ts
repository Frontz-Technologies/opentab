/** Records and provider fills for tests of the engine that books bills. */
import type { InboundDocument } from "@opentab/db/schema";
import { withWithholding } from "@/lib/documents/bill-from-record";
import { statedContent } from "./documents-fixtures";
import { prepareLineReplacement } from "@/lib/expenses";
import type { AfterLink, SourceRecordInput } from "@/lib/documents";

let seq = 0;

/** A mailed receipt of 124.00 that names its supplier. */
export const mail = (
  over: Partial<SourceRecordInput> = {},
): SourceRecordInput => ({
  source: "mailbox",
  externalRef: `msg-${(seq += 1)}`,
  direction: "purchase",
  kind: "receipt",
  amount: "124.00",
  currency: "EUR",
  issueDate: "2026-12-14",
  counterpartyName: "Acme",
  counterpartyTaxId: "123456789",
  documentNumber: "A-7",
  ...over,
});

/** The tax authority's record of the same purchase: 100.00 + 24.00. */
export const sync = (over: Partial<SourceRecordInput> = {}) =>
  mail({
    source: "mydata_received",
    externalRef: `mark-${(seq += 1)}`,
    kind: "invoice",
    bookedVat: "24.00",
    ...over,
  });

/** What a provider's fill gives for a record of `net` + `vat`. */
export const fillOfLines = (
  net: string,
  vat: string,
  rate = "24.00",
): AfterLink => {
  const replacement = prepareLineReplacement([
    {
      sortOrder: 0,
      name: "Acme",
      description: "",
      quantity: "1",
      unitPrice: net,
      taxRate: rate,
      taxAmount: vat,
    },
  ]);
  return Object.assign(async () => {}, {
    // As a provider does: what the record says is withheld is a row of its own.
    prepare: (row: InboundDocument) => ({
      total: replacement.total,
      taxAmount: replacement.taxAmount,
      replacement,
      content: withWithholding(
        statedContent("Acme", net, vat, rate),
        row.withheldAmount,
      ),
      apply: async () => false,
    }),
  });
};

/** The fill of `sync()`. */
export const fill = fillOfLines("100.00", "24.00");
