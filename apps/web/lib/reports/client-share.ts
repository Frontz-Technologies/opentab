/**
 * The share of one client in the revenue, one rule for the dashboard insight,
 * the revenue-by-client chart and the `list_top_clients` tool.
 *
 * A share is a percentage of the revenue of the clients whose net revenue is
 * positive, so it is always between 0 and 100. A client whose net is not
 * positive (credit notes are larger than invoices) has no share. This file
 * imports nothing from the server, so a client component can use it.
 */

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** True when the client's net revenue is above zero (in cents). */
export function isPositiveTotal(total: number): boolean {
  return cents(total) > 0;
}

/** Revenue of the clients with positive net revenue: the base of every share. */
export function positiveTotalOf(totals: number[]): number {
  return cents(totals.filter(isPositiveTotal).reduce((s, t) => s + t, 0));
}

/** Percentage with one decimal, or null when the client has no share. */
export function clientShare(
  total: number,
  positiveTotal: number,
): number | null {
  if (!isPositiveTotal(total) || positiveTotal <= 0) return null;
  return Math.round(((total / positiveTotal) * 100 + Number.EPSILON) * 10) / 10;
}

/** The first `limit` clients with their share, measured against every client. */
export function withClientShares<T extends { total: number }>(
  allClients: T[],
  limit: number,
): (T & { share: number | null })[] {
  const base = positiveTotalOf(allClients.map((c) => c.total));
  return allClients
    .slice(0, limit)
    .map((r) => ({ ...r, share: clientShare(r.total, base) }));
}
