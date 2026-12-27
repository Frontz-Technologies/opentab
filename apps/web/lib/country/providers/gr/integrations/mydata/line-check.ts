import {
  LINE_TOTALS_MISMATCH_MESSAGE,
  VAT_RATE_NOT_SUPPORTED_MESSAGE,
  type IntegrationInvoiceInput,
} from "@opentab/country-kit";
import {
  vatCategoryForRate,
  zeroRatedLineErrors,
} from "@opentab/country-gr/mydata";
import { fromCents, toCents, ZERO } from "./inbound/money-cents";

export type LineItem = IntegrationInvoiceInput["items"][number];

type Totals = Pick<
  IntegrationInvoiceInput["invoice"],
  "subtotal" | "taxAmount" | "total"
>;

/** `toCents` for a stored amount, which can be negative. */
function storedCents(amount: string): bigint {
  return amount.startsWith("-") ? -toCents(amount.slice(1)) : toCents(amount);
}

/** Net amount of a line: `lineTotal` includes VAT, also when the price did not. */
export function lineNet(item: LineItem): string {
  return fromCents(storedCents(item.lineTotal) - storedCents(item.taxAmount));
}

/** Do the lines add up to the document's net, VAT and gross, to the cent? */
function linesMatchTotals(items: LineItem[], totals: Totals): boolean {
  let vat = ZERO;
  let gross = ZERO;
  for (const item of items) {
    vat += storedCents(item.taxAmount);
    gross += storedCents(item.lineTotal);
  }
  return (
    vat === storedCents(totals.taxAmount) &&
    gross === storedCents(totals.total) &&
    gross - vat === storedCents(totals.subtotal)
  );
}

export interface LineRefusal {
  errorCode: string;
  errorMessage: string;
}

/**
 * Why the lines of an invoice or credit note cannot be sent, or null. AADE
 * refuses lines that miss the totals (errors 207 to 209), but has no
 * documented check for a VAT category that does not fit the rate.
 */
export function lineRefusal(
  items: LineItem[],
  totals: Totals,
): LineRefusal | null {
  const [zeroRated] = zeroRatedLineErrors(
    [...items].sort((a, b) => a.sortOrder - b.sortOrder),
  );
  if (zeroRated) {
    return { errorCode: "VAT_EXEMPTION_REQUIRED", errorMessage: zeroRated };
  }
  if (items.some((item) => vatCategoryForRate(item.taxRate) === null)) {
    return {
      errorCode: "VAT_RATE_NOT_SUPPORTED",
      errorMessage: VAT_RATE_NOT_SUPPORTED_MESSAGE,
    };
  }
  if (!linesMatchTotals(items, totals)) {
    return {
      errorCode: "LINE_TOTALS_MISMATCH",
      errorMessage: LINE_TOTALS_MISMATCH_MESSAGE,
    };
  }
  return null;
}
