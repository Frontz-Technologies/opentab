import { Money, minorUnits, roundAmount, sumAmounts } from "./money";
import { allocateLargestRemainder } from "./allocate";

export type TaxType = "vat" | "withholding" | "stamp_duty" | "fee" | "other";
export type TaxInput = {
  taxType: TaxType;
  categoryCode: string | null;
  /** Null only for a VAT row that is "not subject": no rate, no amount. */
  rate: string | null;
};
/** A fixed amount for the whole document, spread over the lines by net. */
export type DocumentTaxInput = {
  taxType: Exclude<TaxType, "vat" | "withholding">;
  categoryCode: string | null;
  amount: string;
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

export class InvalidTotalsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTotalsInputError";
  }
}

const ZERO = "0.00";
const HUNDRED = new Money(100);

type Row = { id: number; lineIndex: number; tax: TaxInput };

/** Equal rates group together however they are written ("24" and "24.0000"). */
function rateKey(rate: string | null): string {
  return rate === null ? "" : new Money(rate).toString();
}

/** Groups tax rows by type|category|rate, keeping input order inside each group. */
function groupRows(rows: Row[]): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = `${row.tax.taxType}|${row.tax.categoryCode}|${rateKey(row.tax.rate)}`;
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
    const key = `${vat.categoryCode}|${rateKey(vat.rate)}`;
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

function assertNotNegative(value: string, what: string): void {
  if (new Money(value).isNegative()) {
    throw new InvalidTotalsInputError(`${what} cannot be negative`);
  }
}

function validate(
  lines: LineInput[],
  documentTaxes: DocumentTaxInput[],
  currency: string,
) {
  for (const line of lines) {
    if (line.taxes.filter((t) => t.taxType === "vat").length > 1) {
      throw new InvalidTotalsInputError(
        `Line ${line.position} has more than one VAT row`,
      );
    }
    assertNotNegative(line.quantity, "Quantity");
    assertNotNegative(line.unitPrice, "Unit price");
    for (const tax of line.taxes) {
      if (tax.rate !== null) assertNotNegative(tax.rate, "Tax rate");
      else if (tax.taxType !== "vat") {
        throw new InvalidTotalsInputError(
          `A ${tax.taxType} tax needs a rate; use a document tax for a fixed amount`,
        );
      }
    }
  }
  if (documentTaxes.length > 0 && lines.length === 0) {
    throw new InvalidTotalsInputError("A document tax needs at least one line");
  }
  for (const tax of documentTaxes) {
    assertNotNegative(tax.amount, "Tax amount");
    if (new Money(tax.amount).decimalPlaces() > minorUnits(currency)) {
      throw new InvalidTotalsInputError(
        `Tax amount has more decimals than ${currency} allows`,
      );
    }
  }
}

export function computeDocument(input: {
  currency: string;
  pricesIncludeTax: boolean;
  lines: LineInput[];
  documentTaxes?: DocumentTaxInput[];
}): { lines: ComputedLine[]; totals: Totals } {
  const { currency, pricesIncludeTax, lines, documentTaxes = [] } = input;
  validate(lines, documentTaxes, currency);

  const gross = lines.map((line) =>
    roundAmount(new Money(line.quantity).times(line.unitPrice), currency),
  );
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

  const sumNets = sumAmounts(nets);
  for (const tax of documentTaxes) {
    const shares = new Money(sumNets).isZero()
      ? nets.map(() => "0")
      : nets.map((n) => new Money(tax.amount).times(n).div(sumNets).toFixed());
    const parts = allocateLargestRemainder(tax.amount, shares, currency);
    computed.forEach((line, i) => {
      line.taxes.push({
        taxType: tax.taxType,
        categoryCode: tax.categoryCode,
        rate: null,
        baseAmount: nets[i],
        amount: parts[i],
      });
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
