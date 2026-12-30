import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { fromCents, toCents, ONE, ZERO } from "./money-cents";
import { vatRateForCategory } from "./vat-category";

/** The fields of a parsed invoice line that the grouping reads. */
export interface VatLine {
  netValue: string;
  vatAmount: string;
  vatCategory: string;
}

export interface VatGroup {
  categoryCode: number;
  /** Percent as a decimal string; "0.00" when the category has no rate. */
  taxRate: string;
  /** False for category 8 and codes this version does not know. */
  rateKnown: boolean;
  net: string;
  /** Sum of the AADE VAT amounts: never recomputed from the rate. */
  vat: string;
}

/**
 * One group per VAT category, in ascending category order, summed in cents.
 * The AADE VAT is kept as sent so that the cents match the tax authority.
 */
export function groupDetailsByVat(lines: readonly VatLine[]): VatGroup[] {
  const sums = new Map<number, { net: bigint; vat: bigint }>();
  for (const line of lines) {
    const code = Number(line.vatCategory);
    const cur = sums.get(code) ?? { net: ZERO, vat: ZERO };
    cur.net += toCents(line.netValue);
    cur.vat += toCents(line.vatAmount);
    sums.set(code, cur);
  }
  return [...sums.entries()]
    .sort(([a], [b]) => a - b)
    .map(([categoryCode, s]) => {
      const rate = vatRateForCategory(categoryCode);
      return {
        categoryCode,
        taxRate: rate ?? "0.00",
        rateKnown: rate !== null,
        net: fromCents(s.net),
        vat: fromCents(s.vat),
      };
    });
}

export interface TotalsCheck {
  ok: boolean;
  netDiffCents: bigint;
  vatDiffCents: bigint;
}

const TOLERANCE_CENTS = ONE;

/** Do the line sums equal the summary net and VAT, within one cent? */
export function checkLineTotals(
  lines: readonly VatLine[],
  summary: { totalNetValue: string; totalVatAmount: string },
): TotalsCheck {
  let net = ZERO;
  let vat = ZERO;
  for (const l of lines) {
    net += toCents(l.netValue);
    vat += toCents(l.vatAmount);
  }
  const abs = (v: bigint) => (v < ZERO ? -v : v);
  const netDiffCents = abs(net - toCents(summary.totalNetValue));
  const vatDiffCents = abs(vat - toCents(summary.totalVatAmount));
  return {
    ok: netDiffCents <= TOLERANCE_CENTS && vatDiffCents <= TOLERANCE_CENTS,
    netDiffCents,
    vatDiffCents,
  };
}

/**
 * The VAT groups with the accepted rounding difference (up to a cent) put on
 * them, so that net, VAT and the total equal the source's summary: the net cent
 * on the group with the largest net, the VAT cent on the one with the most VAT,
 * since a group at no VAT cannot hold any.
 */
export function adjustedGroups(invoice: ParsedInvoice) {
  const groups = groupDetailsByVat(invoice.invoiceDetails).map((g) => ({
    ...g,
  }));
  if (groups.length === 0) return groups;
  const sum = (pick: (g: (typeof groups)[number]) => string) =>
    groups.reduce((t, g) => t + toCents(pick(g)), ZERO);
  const most = (pick: (g: (typeof groups)[number]) => string) =>
    groups.reduce((a, b) => (toCents(pick(b)) > toCents(pick(a)) ? b : a));
  const largest = most((g) => g.net);
  const taxed = most((g) => g.vat);
  largest.net = fromCents(
    toCents(largest.net) +
      toCents(invoice.invoiceSummary.totalNetValue) -
      sum((g) => g.net),
  );
  taxed.vat = fromCents(
    toCents(taxed.vat) +
      toCents(invoice.invoiceSummary.totalVatAmount) -
      sum((g) => g.vat),
  );
  return groups;
}
