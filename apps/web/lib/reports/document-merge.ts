import type {
  ExpenseByCategoryRow,
  OutstandingInvoiceRow,
  RevenueByCientRow,
  TimeBucketRow,
  VatLineRow,
} from "./types";

/** Adds up the rows of the old tables and of `document`, one row per key. Without rows of the second kind the first come back as they are. */
function sumBy<T>(
  a: T[],
  b: T[],
  key: (r: T) => string | number,
  add: (x: T, y: T) => T,
): T[] {
  if (b.length === 0) return a;
  const sums = new Map<string | number, T>();
  for (const r of [...a, ...b]) {
    const o = sums.get(key(r));
    sums.set(key(r), o ? add(o, r) : r);
  }
  return [...sums.values()];
}

const byText = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

export const mergeBuckets = (a: TimeBucketRow[], b: TimeBucketRow[]) =>
  sumBy(
    a,
    b,
    (r) => r.bucket,
    (x, y) => ({ ...x, total: x.total + y.total }),
  ).sort((x, y) => byText(x.bucket, y.bucket));

export const mergeVat = (a: VatLineRow[], b: VatLineRow[]) =>
  sumBy(
    a,
    b,
    (r) => r.rate,
    (x, y) => ({
      ...x,
      taxableBase: x.taxableBase + y.taxableBase,
      vatAmount: x.vatAmount + y.vatAmount,
    }),
  ).sort((x, y) => y.rate - x.rate);

/** The cut to `limit` comes after the sum, so the old rows must come unlimited when `b` has rows. A row without a contact is its own client (name and tax id were its key) and is never summed. */
export const mergeClients = (
  a: RevenueByCientRow[],
  b: RevenueByCientRow[],
  limit: number,
) =>
  b.length === 0
    ? a
    : [
        ...sumBy(
          a,
          b.filter((r) => r.contactId),
          (r) => r.contactId,
          (x, y) => ({
            ...x,
            displayName: y.displayName,
            total: x.total + y.total,
            invoiceCount: x.invoiceCount + y.invoiceCount,
          }),
        ),
        ...b.filter((r) => !r.contactId),
      ]
        .sort(
          (x, y) =>
            y.total - x.total ||
            byText(x.contactId, y.contactId) ||
            byText(x.displayName, y.displayName),
        )
        .slice(0, Math.trunc(limit));

type RawCategory = Omit<ExpenseByCategoryRow, "percentage">;

/** Sums both lists per category and sets the share of the grand total. */
export function mergeCategories(a: RawCategory[], b: RawCategory[]) {
  const rows = sumBy(
    a,
    b,
    (r) => r.categoryId,
    (x, y) => ({
      ...x,
      total: x.total + y.total,
      count: x.count + y.count,
    }),
  ).sort((x, y) => y.total - x.total);
  const all = rows.reduce((sum, r) => sum + r.total, 0);
  return rows.map((r) => ({
    ...r,
    percentage: all > 0 ? Math.round((r.total / all) * 1000) / 10 : 0,
  }));
}

/** `a` and `b` hold the first `offset + limit` rows of each list, both sorted by due date then id. */
export const mergeOwed = (
  a: { rows: OutstandingInvoiceRow[]; total: number },
  b: { rows: OutstandingInvoiceRow[]; total: number },
  offset: number,
  limit: number,
) =>
  b.total === 0
    ? a
    : {
        total: a.total + b.total,
        rows: [...a.rows, ...b.rows]
          .sort(
            (x, y) =>
              byText(x.dueDate ?? "9999", y.dueDate ?? "9999") ||
              byText(x.id, y.id),
          )
          .slice(offset, offset + limit),
      };
