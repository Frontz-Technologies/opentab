/** Equal country codes, or either side unknown, counts as domestic. */
export function isDomesticSupplier(
  contactCountry: string | null,
  orgCountry: string | null,
): boolean {
  if (!contactCountry || !orgCountry) return true;
  return contactCountry.toLowerCase() === orgCountry.toLowerCase();
}

/** True when there is at least one rate and every rate is zero. */
export function allItemsZeroRate(rates: string[]): boolean {
  return rates.length > 0 && rates.every((rate) => Number(rate) === 0);
}
