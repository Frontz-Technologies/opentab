import { Money, roundAmount, sumAmounts } from "./money";
import { allocateLargestRemainder } from "./allocate";

export type TaxType = "vat" | "withholding" | "stamp_duty" | "fee" | "other";
export type TaxInput = {
  taxType: TaxType;
  categoryCode: string | null;
  rate: string | null;
  /** Fixed amount for a tax without a rate (fee, stamp duty, "not subject"). */
  amount?: string;
};
export type LineInput = {
  position: number;
  quantity: string;
  unitPrice: string;
  taxes: TaxInput[];
};
export type ComputedTax = TaxInput & { baseAmount: string; amount: string };
export type ComputedLine = {
  position: number;
  netAmount: string;
  taxes: ComputedTax[];
};
export type Totals = {
  lineNetTotal: string;
  taxExclusiveTotal: string;
  vatTotal: string;
  taxInclusiveTotal: string;
  withholdingTotal: string;
  otherTaxTotal: string;
  payableTotal: string;
};

const ZERO = "0.00";
const HUNDRED = new Money(100);

type Row = { id: number; lineIndex: number; tax: TaxInput };

/** Groups tax rows by type|category|rate, keeping input order inside each group. */
function groupRows(rows: Row[]): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = `${row.tax.taxType}|${row.tax.categoryCode}|${row.tax.rate}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/** Line nets for tax-inclusive prices: each VAT group's net is split by largest remainder. */
function inclusiveNets(
  lines: LineInput[],
  gross: string[],
  currency: string,
): string[] {
  const nets = gross.slice();
  const groups = new Map<string, { rate: string; indexes: number[] }>();
  lines.forEach((line, i) => {
    const vat = line.taxes.find((t) => t.taxType === "vat");
    if (!vat || vat.rate === null) return;
    const key = `${vat.categoryCode}|${vat.rate}`;
    const group = groups.get(key);
    if (group) group.indexes.push(i);
    else groups.set(key, { rate: vat.rate, indexes: [i] });
  });
  for (const { rate, indexes } of groups.values()) {
    const divisor = HUNDRED.plus(rate);
    const groupGross = new Money(sumAmounts(indexes.map((i) => gross[i])));
    const vat = roundAmount(groupGross.times(rate).div(divisor), currency);
    const groupNet = groupGross.minus(vat).toFixed(2);
    const shares = indexes.map((i) =>
      new Money(gross[i]).times(HUNDRED).div(divisor).toFixed(),
    );
    const parts = allocateLargestRemainder(groupNet, shares, currency);
    indexes.forEach((i, k) => {
      nets[i] = parts[k];
    });
  }
  return nets;
}

export function computeDocument(input: {
  currency: string;
  pricesIncludeTax: boolean;
  lines: LineInput[];
}): { lines: ComputedLine[]; totals: Totals } {
  const { currency, pricesIncludeTax, lines } = input;

  const gross = lines.map((line) => {
    if (line.taxes.filter((t) => t.taxType === "vat").length > 1) {
      throw new Error(`Line ${line.position} has more than one VAT row`);
    }
    return roundAmount(
      new Money(line.quantity).times(line.unitPrice),
      currency,
    );
  });
  const nets = pricesIncludeTax
    ? inclusiveNets(lines, gross, currency)
    : gross.slice();

  const rows: Row[] = [];
  lines.forEach((line, lineIndex) =>
    line.taxes.forEach((tax) => rows.push({ id: rows.length, lineIndex, tax })),
  );
  const amounts = rows.map(() => ZERO);

  for (const group of groupRows(rows).values()) {
    const first = group[0].tax;
    const groupNets = group.map((r) => nets[r.lineIndex]);
    if (first.rate !== null) {
      const rate = new Money(first.rate);
      if (first.taxType === "vat" && pricesIncludeTax) {
        // Gross minus net, so the VAT rows add up to the group's VAT exactly.
        for (const r of group) {
          amounts[r.id] = new Money(gross[r.lineIndex])
            .minus(nets[r.lineIndex])
            .toFixed(2);
        }
        continue;
      }
      const groupAmount = roundAmount(
        new Money(sumAmounts(groupNets)).times(rate).div(HUNDRED),
        currency,
      );
      const shares = groupNets.map((n) =>
        new Money(n).times(rate).div(HUNDRED).toFixed(),
      );
      const parts = allocateLargestRemainder(groupAmount, shares, currency);
      group.forEach((r, k) => {
        amounts[r.id] = parts[k];
      });
    } else {
      const groupAmount = first.amount ?? ZERO;
      for (const r of group) {
        if (!new Money(r.tax.amount ?? ZERO).eq(groupAmount)) {
          throw new Error(`Fixed tax rows disagree on amount: ${groupAmount}`);
        }
      }
      const sumNets = sumAmounts(groupNets);
      const shares = new Money(sumNets).isZero()
        ? groupNets.map(() => "0")
        : groupNets.map((n) =>
            new Money(groupAmount).times(n).div(sumNets).toFixed(),
          );
      const parts = allocateLargestRemainder(groupAmount, shares, currency);
      group.forEach((r, k) => {
        amounts[r.id] = parts[k];
      });
    }
  }

  const computed: ComputedLine[] = lines.map((line, i) => ({
    position: line.position,
    netAmount: nets[i],
    taxes: [],
  }));
  for (const r of rows) {
    computed[r.lineIndex].taxes.push({
      ...r.tax,
      baseAmount: nets[r.lineIndex],
      amount: amounts[r.id],
    });
  }

  return { lines: computed, totals: totalsFromRows(computed) };
}

/** Recorded mode: sums the stored rows, no recomputation. */
export function totalsFromRows(lines: ComputedLine[]): Totals {
  const rows = lines.flatMap((line) => line.taxes);
  const sumOf = (types: TaxType[]) =>
    sumAmounts(
      rows.filter((r) => types.includes(r.taxType)).map((r) => r.amount),
    );

  const lineNetTotal = sumAmounts(lines.map((line) => line.netAmount));
  const vatTotal = sumOf(["vat"]);
  const withholdingTotal = sumOf(["withholding"]);
  const otherTaxTotal = sumOf(["stamp_duty", "fee", "other"]);
  const taxInclusiveTotal = new Money(lineNetTotal).plus(vatTotal).toFixed(2);
  const payableTotal = new Money(taxInclusiveTotal)
    .plus(otherTaxTotal)
    .minus(withholdingTotal)
    .toFixed(2);

  return {
    lineNetTotal,
    taxExclusiveTotal: lineNetTotal,
    vatTotal,
    taxInclusiveTotal,
    withholdingTotal,
    otherTaxTotal,
    payableTotal,
  };
}
