// A parsed issued myDATA record as a sale: the source's amounts as recorded,
// never calculated again. Pure; nothing here reads or writes the database.

import type { NewDocument } from "@/lib/books";
import type { SourceSale } from "@/lib/inbox";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import type { InboxItem } from "@opentab/db/schema";
import { externalExtrasNote } from "./external-totals";
import { BuildError } from "./received-builder";
import {
  invoiceIdempotencyKey,
  isPaidOnSpot,
  plusDays,
} from "./sale-build-helpers";
import { fromCents, toCents, ZERO } from "./money-cents";
import {
  adjustedGroups,
  checkLineTotals,
  groupDetailsByVat,
} from "./vat-groups";
import { MYDATA_CURRENCY } from "@opentab/country-gr/mydata";

/** Days from the issue date to the due date: AADE has none. */
const DUE_DAYS = 30;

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
 * The document of a sale: one line per VAT rate with the source's
 * VAT, and the amounts kept back or added on the first line as tax rows
 * (withholding, fee, stamp duty, other). Returns null when the client keeps
 * back more than the document is worth: a person decides, no document.
 */
function saleDocument(args: {
  kind: "invoice" | "credit_note";
  row: InboxItem;
  invoice: ParsedInvoice;
}): SourceSale["document"] | null {
  const { kind, row, invoice } = args;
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
  const extras = externalExtrasNote(invoice.invoiceSummary);
  return {
    orgId: row.orgId,
    kind,
    origin: "integration",
    integration: "mydata",
    ...(kind === "credit_note" ? { reason: "other" } : {}),
    issuer: "external",
    status: "issued",
    number: row.documentNumber?.slice(0, 50) || null,
    counterpartyName: (row.counterpartyName ?? "").slice(0, 255) || null,
    counterpartyTaxId: party?.vatNumber ?? null,
    counterpartyCountry: party?.country ?? null,
    issueDate: issued,
    dueDate: kind === "invoice" ? plusDays(issued, DUE_DAYS) : undefined,
    currencyCode: MYDATA_CURRENCY,
    exchangeRate: "1",
    rateBase: MYDATA_CURRENCY,
    sentAt: new Date(`${issued}T00:00:00Z`),
    issuedAt: new Date(`${issued}T00:00:00Z`),
    internalNotes: [`myDATA MARK ${invoice.mark}`, extras]
      .filter(Boolean)
      .join("\n"),
    importIdempotencyKey: invoiceIdempotencyKey(
      row.orgId,
      row.source,
      row.externalRef ?? "",
      kind === "invoice" ? "mydata-invoice" : "mydata-credit-note",
    ),
    content: { mode: "recorded", lines },
  };
}

/**
 * The stored record as a sale. Throws BuildError: totals_mismatch,
 * currency_not_eur, kept_back_exceeds_total.
 */
export function saleReading(
  row: InboxItem,
  invoice: ParsedInvoice,
  kind: "invoice" | "credit_note",
): SourceSale {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  if (
    kind === "credit_note" &&
    row.currency !== null &&
    row.currency.toUpperCase() !== MYDATA_CURRENCY
  ) {
    throw new BuildError("currency_not_eur");
  }
  const document = saleDocument({ kind, row, invoice });
  if (!document) throw new BuildError("kept_back_exceeds_total");
  const party = invoice.counterpart;
  return {
    document,
    client: party?.vatNumber
      ? {
          taxId: party.vatNumber,
          country: party.country,
          name: row.counterpartyName,
        }
      : null,
    paidOnSpot: kind === "invoice" && isPaidOnSpot(invoice),
    credits:
      kind === "credit_note"
        ? (invoice.invoiceHeader.correlatedInvoices ?? [])
        : [],
  };
}
