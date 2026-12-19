import { Money, minorUnits } from "./money";

/**
 * Splits `total` over `shares` in whole minor units so the parts add up to the
 * total exactly. Shares are unrounded amounts at the total's scale; the
 * largest fractional remainder gets the leftover units, ties to the lower index.
 */
export function allocateLargestRemainder(
  total: string,
  shares: string[],
  currency: string,
): string[] {
  const unit = new Money(10).pow(-minorUnits(currency));
  const totalUnits = new Money(total).div(unit).toDecimalPlaces(0);

  if (shares.length === 0) {
    if (totalUnits.isZero()) return [];
    throw new Error("Cannot allocate a non-zero total to zero shares");
  }

  const units = shares.map((share) => new Money(share).div(unit));
  if (units.every((u) => u.isZero())) {
    return shares.map((_, index) =>
      (index === 0 ? totalUnits : new Money(0)).times(unit).toFixed(2),
    );
  }

  const floors = units.map((u) => u.floor());
  const remainingUnits = totalUnits.minus(
    floors.reduce((sum, f) => sum.plus(f), new Money(0)),
  );
  if (remainingUnits.isNegative() || remainingUnits.gt(shares.length)) {
    throw new Error("Total does not match the sum of shares");
  }
  const remaining = remainingUnits.toNumber();

  const extra = new Set(
    units
      .map((u, index) => ({ remainder: u.minus(floors[index]), index }))
      .sort((a, b) => b.remainder.cmp(a.remainder) || a.index - b.index)
      .slice(0, remaining)
      .map((entry) => entry.index),
  );

  return floors.map((floor, index) =>
    floor
      .plus(extra.has(index) ? 1 : 0)
      .times(unit)
      .toFixed(2),
  );
}
