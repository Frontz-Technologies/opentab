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
  const target = new Money(fileTotal);

  if (pricesIncludeTax) {
    const computed = computedFit(lines, currency, true);
    if (new Money(computed.total).eq(target)) {
      return { ok: true, lines: computed.fitted };
    }
    return {
      ok: false,
      linesTotal: computed.total,
      fitsOtherWay:
        new Money(perLineFit(lines, currency).total).eq(target) ||
        new Money(computedFit(lines, currency, false).total).eq(target),
    };
  }

  const perLine = perLineFit(lines, currency);
  if (new Money(perLine.total).eq(target)) {
    return { ok: true, lines: perLine.fitted };
  }

  const grouped = computedFit(lines, currency, false);
  if (new Money(grouped.total).eq(target)) {
    return { ok: true, lines: grouped.fitted };
  }

  return {
    ok: false,
    linesTotal: perLine.total,
    fitsOtherWay: new Money(computedFit(lines, currency, true).total).eq(
      target,
    ),
  };
}
