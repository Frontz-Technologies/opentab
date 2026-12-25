// A parsed issued myDATA record as the input of a sale in `document`: the
// source's amounts as recorded, never calculated again. Pure; nothing here
// reads or writes the database.

import type { NewDocument } from "@/lib/books";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import type { InboundDocument } from "@opentab/db/schema";
import { computeExternalTotals, externalExtrasNote } from "./external-totals";
import { fromCents, toCents, ZERO } from "./money-cents";
import { groupDetailsByVat } from "./vat-groups";

const AMOUNT = /^\d+(\.\d{1,2})?$/;

interface SaleAmounts {
  net: string;
  vat: string;
  withheld: string;
  deductions: string;
  fees: string;
  stampDuty: string;
  other: string;
}

interface SaleHeaderTotals {
  taxExclusive: string;
  vat: string;
  taxInclusive: string;
  withholding: string;
  otherTax: string;
  payable: string;
}

/** Header amounts of an imported sale. What the client keeps back (withheld tax, deductions) lowers the payable amount; null when more is kept back than is owed. */
function saleHeaderTotals(s: SaleAmounts): SaleHeaderTotals | null {
  for (const value of Object.values(s)) {
    if (!AMOUNT.test(value)) throw new RangeError("bad amount");
  }
  const net = toCents(s.net);
  const vat = toCents(s.vat);
  const kept = toCents(s.withheld) + toCents(s.deductions);
  const otherTax = toCents(s.fees) + toCents(s.stampDuty) + toCents(s.other);
  const taxInclusive = net + vat;
  const payable = taxInclusive + otherTax - kept;
  if (payable < ZERO) return null;
  return {
    taxExclusive: fromCents(net),
    vat: fromCents(vat),
    taxInclusive: fromCents(taxInclusive),
    withholding: fromCents(kept),
    otherTax: fromCents(otherTax),
    payable: fromCents(payable),
  };
}

/**
 * The document's VAT category of an AADE group: a rate above zero is standard
 * (S), the exempt category 7 is E, any other code is O. E and O need an
 * exemption reason, which this base cannot store without one (it is not
 * invented here); the refusal reaches the sync as `exemption_reason_required`.
 */
function vatCodeOf(g: ReturnType<typeof groupDetailsByVat>[number]): string {
  if (g.rateKnown && toCents(g.taxRate) > ZERO) return "S";
  return g.categoryCode === 7 ? "E" : "O";
}

/**
 * The VAT groups with the accepted rounding difference (up to a cent) put on
 * the largest group, so that net, VAT and the total equal the source's summary.
 */
function adjustedGroups(invoice: ParsedInvoice) {
  const groups = groupDetailsByVat(invoice.invoiceDetails).map((g) => ({
    ...g,
  }));
  if (groups.length === 0) return groups;
  const sum = (pick: (g: (typeof groups)[number]) => string) =>
    groups.reduce((t, g) => t + toCents(pick(g)), ZERO);
  const largest = groups.reduce((a, b) =>
    toCents(b.net) > toCents(a.net) ? b : a,
  );
  largest.net = fromCents(
    toCents(largest.net) +
      toCents(invoice.invoiceSummary.totalNetValue) -
      sum((g) => g.net),
  );
  largest.vat = fromCents(
    toCents(largest.vat) +
      toCents(invoice.invoiceSummary.totalVatAmount) -
      sum((g) => g.vat),
  );
  return groups;
}

type Summary = ParsedInvoice["invoiceSummary"];
type RecordedLine = Extract<
  NewDocument["content"],
  { mode: "recorded" }
>["lines"][number];

/** The summary as amounts; a field the source left out is 0.00. */
function amountsOf(s: Summary): SaleAmounts {
  const or0 = (v: string | undefined) =>
    v === undefined || v === "" ? "0" : v;
  return {
    net: s.totalNetValue,
    vat: s.totalVatAmount,
    withheld: or0(s.totalWithheldAmount),
    deductions: or0(s.totalDeductionsAmount),
    fees: or0(s.totalFeesAmount),
    stampDuty: or0(s.totalStampDutyAmount),
    other: or0(s.totalOtherTaxesAmount),
  };
}

/**
 * The input for `createDocumentOnce`: one line per VAT rate with the source's
 * VAT, and the amounts kept back or added on the first line as tax rows
 * (withholding, fee, stamp duty, other). Returns null when the client keeps
 * back more than the document is worth: a person decides, no document.
 */
export function saleDocumentInput(args: {
  orgId: string;
  kind: "invoice" | "credit_note";
  row: InboundDocument;
  invoice: ParsedInvoice;
  contactId: string;
  key: string;
  dueDate?: string;
}): (NewDocument & { importIdempotencyKey: string }) | null {
  const { row, invoice } = args;
  const amounts = amountsOf(invoice.invoiceSummary);
  const header = saleHeaderTotals(amounts);
  if (!header) return null;
  const label = (row.documentNumber || "myDATA").slice(0, 255);
  const lines: RecordedLine[] = adjustedGroups(invoice).map((g) => ({
    name: label,
    description: g.rateKnown ? null : `VAT category ${g.categoryCode}`,
    quantity: "1",
    unitPrice: g.net,
    netAmount: g.net,
    taxes: [
      {
        taxType: "vat" as const,
        categoryCode: vatCodeOf(g),
        rate: g.rateKnown ? g.taxRate : null,
        baseAmount: g.net,
        amount: g.vat,
      },
    ],
  }));
  const extra = (
    taxType: "withholding" | "fee" | "stamp_duty" | "other",
    amount: string,
  ) =>
    toCents(amount) > ZERO
      ? [
          {
            taxType,
            categoryCode: null,
            rate: null,
            baseAmount: lines[0].netAmount,
            amount,
          },
        ]
      : [];
  lines[0].taxes.push(
    ...extra("withholding", header.withholding),
    ...extra("fee", amounts.fees),
    ...extra("stamp_duty", amounts.stampDuty),
    ...extra("other", amounts.other),
  );
  const issued = invoice.invoiceHeader.issueDate;
  const party = invoice.counterpart;
  const totals = computeExternalTotals(invoice.invoiceSummary);
  const extras = externalExtrasNote(
    totals.extras,
    invoice.invoiceSummary.totalWithheldAmount,
  );
  return {
    orgId: args.orgId,
    kind: args.kind,
    origin: "integration",
    integration: "mydata",
    ...(args.kind === "credit_note" ? { reason: "other" } : {}),
    issuer: "external",
    status: "issued",
    number: row.documentNumber?.slice(0, 50) || null,
    contactId: args.contactId,
    counterpartyName: (row.counterpartyName ?? "").slice(0, 255) || null,
    counterpartyTaxId: party?.vatNumber ?? null,
    counterpartyCountry: party?.country ?? null,
    issueDate: issued,
    dueDate: args.dueDate,
    currencyCode: "EUR",
    exchangeRate: "1",
    sentAt: new Date(`${issued}T00:00:00Z`),
    issuedAt: new Date(`${issued}T00:00:00Z`),
    internalNotes: [`myDATA MARK ${invoice.mark}`, extras]
      .filter(Boolean)
      .join("\n"),
    importIdempotencyKey: args.key,
    content: { mode: "recorded", lines },
  };
}
