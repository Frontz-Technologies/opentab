// What a parsed received (or transmitted purchase) myDATA record says about a
// bill: one line per VAT rate with the source's VAT, what is added or kept back
// as tax rows, and a note. Pure; nothing here reads or writes the database.

import type { NewDocument } from "@/lib/books";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { receivedExpenseExtras } from "./external-totals";
import type { PurchaseReading } from "./interpret";
import { fromCents, toCents, ZERO } from "./money-cents";
import { adjustedGroups, groupDetailsByVat } from "./vat-groups";

type Content = Extract<
  NonNullable<NewDocument["content"]>,
  { mode: "recorded" }
>;
type Line = Content["lines"][number];
type Summary = ParsedInvoice["invoiceSummary"];

/**
 * One line per VAT rate. VAT the business cannot book as input VAT (`toCost`)
 * is part of the price, at no VAT.
 */
function lines(
  invoice: ParsedInvoice,
  reading: PurchaseReading | null,
  label: string,
): Line[] | null {
  const own = reading?.expenseLines ?? invoice.invoiceDetails;
  // The rounding cent goes on only when the lines are the whole document.
  const groups =
    own.length === invoice.invoiceDetails.length
      ? adjustedGroups(invoice)
      : groupDetailsByVat(own);
  const toCost = reading !== null && reading.treatment !== "book";
  // VAT that no known rate explains cannot be booked, nor dropped.
  const unexplained = (g: (typeof groups)[number]) =>
    !toCost && toCents(g.taxRate) === ZERO && toCents(g.vat) !== ZERO;
  if (groups.some(unexplained)) return null;
  return groups.map((g) => {
    const net = toCost ? fromCents(toCents(g.net) + toCents(g.vat)) : g.net;
    const rate = toCost ? "0.00" : g.taxRate;
    return {
      name: label,
      description: g.rateKnown ? null : `VAT category ${g.categoryCode}`,
      quantity: "1",
      unitPrice: net,
      netAmount: net,
      taxes: [
        {
          taxType: "vat",
          categoryCode: toCents(rate) > ZERO ? "S" : "Z",
          rate,
          baseAmount: net,
          amount: toCost ? "0.00" : g.vat,
        },
      ],
    };
  });
}

const cents = (value: string | undefined) => toCents(value || "0");

/**
 * The tax rows beside VAT, for the first line: fees, stamp duty and other
 * charges as the supplier states them when its own sum holds, and what the
 * buyer withholds, which lowers what is owed. With deductions only the
 * difference of the charges is booked.
 */
function extraRows(s: Summary, base: string): Line["taxes"] {
  const row = (
    taxType: "fee" | "stamp_duty" | "other" | "withholding",
    amount: bigint,
  ): Line["taxes"] =>
    amount > ZERO
      ? [
          {
            taxType,
            categoryCode: null,
            rate: null,
            baseAmount: base,
            amount: fromCents(amount),
          },
        ]
      : [];
  const { itemAmount } = receivedExpenseExtras(s);
  const charges =
    itemAmount === null
      ? []
      : cents(s.totalDeductionsAmount) > ZERO
        ? row("other", toCents(itemAmount))
        : [
            ...row("fee", cents(s.totalFeesAmount)),
            ...row("stamp_duty", cents(s.totalStampDutyAmount)),
            ...row("other", cents(s.totalOtherTaxesAmount)),
          ];
  return [...charges, ...row("withholding", cents(s.totalWithheldAmount))];
}

/**
 * The lines, amounts and note of the bill. `mismatch` when the booked amounts
 * cannot be the printed total: a person checks. A code when the record cannot
 * be booked at all.
 */
export function receivedDocumentInput(
  invoice: ParsedInvoice,
  reading: PurchaseReading | null,
  label: string,
):
  | { content: Content; internalNotes: string; mismatch: boolean }
  | "vat_without_rate"
  | "kept_back_exceeds_total" {
  const built = lines(invoice, reading, label.slice(0, 255));
  if (!built) return "vat_without_rate";
  const extras = receivedExpenseExtras(invoice.invoiceSummary);
  built[0].taxes.push(...extraRows(invoice.invoiceSummary, built[0].netAmount));
  const owed = built.reduce(
    (sum, line) =>
      line.taxes.reduce(
        (s, t) =>
          t.taxType === "withholding"
            ? s - toCents(t.amount)
            : s + toCents(t.amount),
        sum + toCents(line.netAmount),
      ),
    ZERO,
  );
  if (owed < ZERO) return "kept_back_exceeds_total";
  return {
    content: { mode: "recorded", lines: built },
    internalNotes: [`myDATA MARK ${invoice.mark}`, extras.note]
      .filter(Boolean)
      .join("\n"),
    mismatch: extras.mismatch,
  };
}
