import { sql, type SQL } from "drizzle-orm";
import { openBalanceSql } from "@/lib/books";
import {
  OWED_KINDS,
  clientName,
  docGross,
  docNet,
  docScope,
  noContact,
  owedStatus,
  purchaseCounts,
  revenueCounts,
  signSql,
} from "./document-sql";
import { rowsOf, type DbInstance } from "./sql";
import type {
  AgeingBucketRow,
  ExpenseByCategoryRow,
  OutstandingInvoiceRow,
  RevenueByCientRow,
  TimeBucketRow,
  VatLineRow,
} from "./types";

// The `document` branch of every report reader, in the row shapes of queries.ts.

type Side = "sale" | "purchase";
export type W = { orgId: string; start: Date; end: Date; db: DbInstance };
const day = (d: Date) => d.toISOString().slice(0, 10);
const bucketRows = (rows: Record<string, unknown>[]): TimeBucketRow[] =>
  rows.map((r) => ({
    bucket: String(r.bucket).slice(0, 10),
    total: Number(r.total),
  }));

/** Sum and count of one side. Revenue counts invoices only; purchases count every row. */
async function docTotal(side: Side, w: W, amount: SQL) {
  const { orgId, start, end, db } = w;
  const counts = side === "sale" ? revenueCounts(orgId) : purchaseCounts;
  const counted = side === "sale" ? sql`${signSql(orgId)} > 0` : sql`true`;
  const r = rowsOf(
    await db.execute(sql`
      SELECT COALESCE(SUM(${signSql(orgId)} * ${amount}), 0) AS total,
        COUNT(*) FILTER (WHERE ${counted})::int AS count
      FROM document d
      WHERE ${docScope(side, orgId, day(start), day(end))} AND ${counts}`),
  )[0];
  return { total: Number(r?.total ?? 0), count: Number(r?.count ?? 0) };
}

/** The old sum and count plus the document ones of one side. */
export async function addTotal(
  side: Side,
  w: W,
  amount: SQL,
  old: { total: number; count: number },
) {
  const docs = await docTotal(side, w, amount);
  return { total: old.total + docs.total, count: old.count + docs.count };
}

export async function docRevenueByClient(w: W): Promise<RevenueByCientRow[]> {
  const { orgId, start, end, db } = w;
  const rows = rowsOf(
    await db.execute(sql`
      SELECT d.contact_id, ${clientName} AS display_name,
        SUM(${signSql(orgId)} * ${docNet}) AS total,
        COUNT(*) FILTER (WHERE ${signSql(orgId)} > 0)::int AS invoice_count
      FROM document d
      LEFT JOIN contact c ON c.org_id = d.org_id AND c.id = d.contact_id
      WHERE ${docScope("sale", orgId, day(start), day(end))} AND ${revenueCounts(orgId)}
      GROUP BY d.contact_id, c.display_name, ${noContact("d.counterparty_name")}, ${noContact("d.counterparty_tax_id")}`),
  );
  return rows.map((r) => ({
    contactId: String(r.contact_id ?? ""),
    displayName: String(r.display_name),
    total: Number(r.total),
    invoiceCount: Number(r.invoice_count),
  }));
}

export async function docPeriod(
  side: Side,
  w: W,
  bucket: "day" | "week" | "month",
  amount: SQL,
) {
  const { orgId, start, end, db } = w;
  const counts = side === "sale" ? revenueCounts(orgId) : purchaseCounts;
  return bucketRows(
    rowsOf(
      await db.execute(sql`
        SELECT date_trunc(${bucket}, d.issue_date::timestamp) AS bucket,
          SUM(${signSql(orgId)} * ${amount}) AS total
        FROM document d
        WHERE ${docScope(side, orgId, day(start), day(end))} AND ${counts}
        GROUP BY 1`),
    ),
  );
}

export const expenseAmount = (reclaimsVat: boolean): SQL =>
  reclaimsVat ? docNet : docGross;

export async function docExpensesByCategory(
  w: W,
  reclaimsVat: boolean,
): Promise<Omit<ExpenseByCategoryRow, "percentage">[]> {
  const { orgId, start, end, db } = w;
  const rows = rowsOf(
    await db.execute(sql`
      SELECT d.category_id, COALESCE(ec.name, 'Uncategorized') AS category,
        COALESCE(SUM(${signSql(orgId)} * ${expenseAmount(reclaimsVat)}), 0) AS total, COUNT(*)::int AS count
      FROM document d
      LEFT JOIN expense_category ec ON ec.id = d.category_id AND ec.org_id = d.org_id
      WHERE ${docScope("purchase", orgId, day(start), day(end))} AND ${purchaseCounts}
      GROUP BY d.category_id, ec.name`),
  );
  return rows.map((r) => ({
    categoryId: String(r.category_id ?? ""),
    category: String(r.category),
    total: Number(r.total),
    count: Number(r.count),
  }));
}

const OPEN = openBalanceSql("d");
const owed = (orgId: string): SQL =>
  sql`${docScope("sale", orgId, null, null, OWED_KINDS)} AND ${owedStatus} AND ${OPEN} > 0`;

export async function docOutstandingAgeing(
  orgId: string,
  today: string | undefined,
  db: DbInstance,
): Promise<AgeingBucketRow[]> {
  const t = today ? sql`${today}::date` : sql`CURRENT_DATE`;
  const rows = rowsOf(
    await db.execute(sql`
      SELECT CASE
          WHEN d.due_date IS NULL THEN 'no_due_date'
          WHEN d.due_date >= ${t} THEN 'not_due'
          WHEN (${t} - d.due_date) <= 30 THEN 'overdue_1_30'
          WHEN (${t} - d.due_date) <= 60 THEN 'overdue_31_60'
          WHEN (${t} - d.due_date) <= 90 THEN 'overdue_61_90'
          ELSE 'overdue_over_90' END AS bucket,
        COALESCE(SUM(${OPEN} * d.exchange_rate), 0) AS total, COUNT(*)::int AS count
      FROM document d WHERE ${owed(orgId)} GROUP BY 1`),
  );
  return rows.map((r) => ({
    bucket: String(r.bucket) as AgeingBucketRow["bucket"],
    total: Number(r.total),
    count: Number(r.count),
  }));
}

type Owed = {
  total: number;
  count: number;
  overdueTotal: number;
  overdueCount: number;
};

/** The old owed totals plus the document ones, from the ageing buckets. */
export function addOwed(buckets: AgeingBucketRow[], old: Owed): Owed {
  const sum = (rows: AgeingBucketRow[], k: "total" | "count") =>
    rows.reduce((n, r) => n + r[k], 0);
  const late = buckets.filter((b) => b.bucket.startsWith("overdue"));
  return {
    total: old.total + sum(buckets, "total"),
    count: old.count + sum(buckets, "count"),
    overdueTotal: old.overdueTotal + sum(late, "total"),
    overdueCount: old.overdueCount + sum(late, "count"),
  };
}

/** The old ageing rows plus the document buckets, per bucket. */
export const addAgeing = (old: AgeingBucketRow[], docs: AgeingBucketRow[]) =>
  old.map((r) => {
    const x = docs.find((d) => d.bucket === r.bucket);
    return {
      ...r,
      total: r.total + (x?.total ?? 0),
      count: r.count + (x?.count ?? 0),
    };
  });

/** The oldest-due owed documents first; `total` is the count before limit and offset. */
export async function docOutstandingList(
  orgId: string,
  opts: {
    today: string;
    filter: "all" | "overdue";
    limit: number;
    offset: number;
  },
  db: DbInstance,
): Promise<{ rows: OutstandingInvoiceRow[]; total: number }> {
  const late =
    opts.filter === "overdue"
      ? sql`AND d.due_date < ${opts.today}::date`
      : sql``;
  const [page, count] = await Promise.all([
    db.execute(sql`
      SELECT d.id, d.number, d.contact_id, ${clientName} AS client_name, d.issue_date, d.due_date, d.currency_code,
        ${OPEN} AS balance_original, ${OPEN} * d.exchange_rate AS balance,
        CASE WHEN d.due_date IS NULL THEN 0 ELSE GREATEST(${opts.today}::date - d.due_date, 0) END AS days_overdue
      FROM document d
      LEFT JOIN contact c ON c.org_id = d.org_id AND c.id = d.contact_id
      WHERE ${owed(orgId)} ${late}
      ORDER BY d.due_date ASC NULLS LAST, d.id ASC
      LIMIT ${Math.trunc(opts.limit)} OFFSET ${Math.trunc(opts.offset)}`),
    db.execute(
      sql`SELECT COUNT(*)::int AS total FROM document d WHERE ${owed(orgId)} ${late}`,
    ),
  ]);
  return {
    rows: rowsOf(page).map((r) => ({
      id: String(r.id),
      invoiceNumber: r.number == null ? null : String(r.number),
      contactId: r.contact_id == null ? null : String(r.contact_id),
      contactName: String(r.client_name),
      issueDate: String(r.issue_date).slice(0, 10),
      dueDate: r.due_date == null ? null : String(r.due_date).slice(0, 10),
      currencyCode: String(r.currency_code),
      balanceOriginal: Number(r.balance_original),
      balance: Number(r.balance),
      daysOverdue: Number(r.days_overdue),
    })),
    total: Number(rowsOf(count)[0]?.total ?? 0),
  };
}

/**
 * VAT per rate over line and VAT rows. A line without a VAT row counts at rate 0
 * with its net amount, like the old tables, which store a rate on every line.
 */
export async function docVat(side: Side, w: W): Promise<VatLineRow[]> {
  const { orgId, start, end, db } = w;
  const counts = side === "sale" ? revenueCounts(orgId) : purchaseCounts;
  const rows = rowsOf(
    await db.execute(sql`
      SELECT COALESCE(t.rate, 0) AS tax_rate,
        SUM(${signSql(orgId)} * COALESCE(t.base_amount, l.net_amount) * d.exchange_rate) AS taxable_base,
        SUM(${signSql(orgId)} * COALESCE(t.amount, 0) * d.exchange_rate) AS vat_amount
      FROM document d
      JOIN document_line l ON l.org_id = d.org_id AND l.document_id = d.id
      LEFT JOIN document_line_tax t ON t.org_id = l.org_id AND t.document_id = l.document_id
        AND t.line_id = l.id AND t.tax_type = 'vat'
      WHERE ${docScope(side, orgId, day(start), day(end))} AND ${counts}
      GROUP BY 1 ORDER BY 1 DESC`),
  );
  return rows.map((r) => ({
    rate: Number(r.tax_rate),
    label: `${Number(r.tax_rate)}%`,
    taxableBase: Number(r.taxable_base),
    vatAmount: Number(r.vat_amount),
  }));
}
