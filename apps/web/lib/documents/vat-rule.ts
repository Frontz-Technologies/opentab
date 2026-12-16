/** True when there is at least one rate and every rate is zero. */
export function allItemsZeroRate(rates: string[]): boolean {
  return rates.length > 0 && rates.every((rate) => Number(rate) === 0);
}
