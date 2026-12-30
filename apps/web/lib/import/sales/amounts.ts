import { computeDocument, Money, roundAmount, sumAmounts } from "@/lib/books";

type SaleLine = { quantity: string; unitPrice: string; taxRate: string };
type FittedLine = {
  netAmount: string;
  categoryCode: "S" | "Z";
  taxAmount: string;
};

/** "Z" for a zero rate ("0", "0.00"), "S" for anything else. */
function categoryOf(taxRate: string): "S" | "Z" {
  return new Money(taxRate).isZero() ? "Z" : "S";
}

function documentLines(lines: SaleLine[]) {
  return lines.map((line, index) => ({
    position: index + 1,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    taxes: [
      {
        taxType: "vat" as const,
        categoryCode: categoryOf(line.taxRate),
        rate: line.taxRate,
      },
    ],
  }));
}

/** Way 3a: each line rounded on its own, tax on the rounded net. */
function perLineFit(lines: SaleLine[], currency: string) {
  const fitted = lines.map((line) => {
    const netAmount = roundAmount(
      new Money(line.quantity).times(line.unitPrice),
      currency,
    );
    const taxAmount = roundAmount(
      new Money(netAmount).times(line.taxRate).div(100),
      currency,
    );
    return { netAmount, categoryCode: categoryOf(line.taxRate), taxAmount };
  });
  return {
    fitted,
    total: sumAmounts(fitted.flatMap((l) => [l.netAmount, l.taxAmount])),
  };
}

function computedFit(
  lines: SaleLine[],
  currency: string,
  pricesIncludeTax: boolean,
): { fitted: FittedLine[]; total: string } {
  const computed = computeDocument({
    currency,
    pricesIncludeTax,
    lines: documentLines(lines),
  });
  return {
    fitted: computed.lines.map((line, index) => ({
      netAmount: line.netAmount,
      categoryCode: categoryOf(lines[index].taxRate),
      taxAmount: line.taxes[0].amount,
    })),
    total: computed.totals.payableTotal,
  };
}

/**
 * Accepts imported sale lines only when they add up to the file total to the
 * cent: per-line rounding first, then per-rate grouping (or the tax-inclusive
 * split when the prices include VAT). Never fits with a tolerance.
 */
export function saleAmounts(
  lines: SaleLine[],
  fileTotal: string,
  currency: string,
  pricesIncludeTax: boolean,
):
  | { ok: true; lines: FittedLine[] }
  | { ok: false; linesTotal: string; fitsOtherWay: boolean } {
  const ways = (withVat: boolean) =>
    withVat
      ? [() => computedFit(lines, currency, true)]
      : [
          () => perLineFit(lines, currency),
          () => computedFit(lines, currency, false),
        ];
  const fits = (total: string) => new Money(total).eq(fileTotal);

  for (const way of ways(pricesIncludeTax)) {
    const result = way();
    if (fits(result.total)) {
      return { ok: true, lines: result.fitted };
    }
  }

  return {
    ok: false,
    linesTotal: ways(pricesIncludeTax)[0]().total,
    fitsOtherWay: ways(!pricesIncludeTax).some((way) => fits(way().total)),
  };
}
