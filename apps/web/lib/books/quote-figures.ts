import { isKnownCurrency, Money } from "./money";
import { computeDocument } from "./totals";

export type QuoteFigureInput = {
  quantity: string;
  unitPrice: string;
  taxRate: string;
};
export type QuoteFigures = {
  lines: { taxAmount: string; lineTotal: string }[];
  totals: { subtotal: string; taxAmount: string; total: string };
};

/** A preview with no currency yet, or one we do not know, rounds as this one: only its two decimals are taken. */
const TWO_DECIMALS = "EUR";

const PLAIN = /^(\d+(\.\d*)?|\.\d+)$/;
/** A number being typed ("", "abc") counts as 0 so a preview never throws. */
const plain = (s: string) => (PLAIN.test(s) ? s : "0");

/**
 * What a quote stores and shows: the same calculation as a document
 * (`computeDocument`), so an invoice made from the quote has the same total.
 * Pure and free of server code, so the form can run it in the browser.
 */
export function quoteFigures(
  items: QuoteFigureInput[],
  pricesIncludeTax: boolean,
  currency: string,
): QuoteFigures {
  const { lines, totals } = computeDocument({
    // A code read from a receipt may be none we know.
    currency: isKnownCurrency(currency) ? currency : TWO_DECIMALS,
    pricesIncludeTax,
    lines: items.map((item, i) => {
      const rate = plain(item.taxRate);
      return {
        position: i + 1,
        quantity: plain(item.quantity),
        unitPrice: plain(item.unitPrice),
        taxes: [
          {
            taxType: "vat" as const,
            categoryCode: Number(rate) > 0 ? "S" : "Z",
            rate,
          },
        ],
      };
    }),
  });
  return {
    lines: lines.map((line) => {
      const taxAmount = line.taxes[0].amount;
      return {
        taxAmount,
        lineTotal: new Money(line.netAmount).plus(taxAmount).toFixed(2),
      };
    }),
    totals: {
      subtotal: totals.lineNetTotal,
      taxAmount: totals.vatTotal,
      total: totals.taxInclusiveTotal,
    },
  };
}

/**
 * The rows with their VAT and total, from one calculation over all of them, so
 * they add up to the footer. A row that keeps its amounts is the same object.
 */
export function withFigures<
  T extends QuoteFigureInput & QuoteFigures["lines"][number],
>(items: T[], pricesIncludeTax: boolean, currency: string): T[] {
  const { lines } = quoteFigures(items, pricesIncludeTax, currency);
  return items.map((item, i) => {
    const { taxAmount, lineTotal } = lines[i];
    return taxAmount === item.taxAmount && lineTotal === item.lineTotal
      ? item
      : { ...item, taxAmount, lineTotal };
  });
}
