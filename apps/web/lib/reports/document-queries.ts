import { sql, type SQL } from "drizzle-orm";
import { openBalanceSql } from "@/lib/books";
import {
  OWED_KINDS,
  docGross,
  docNet,
  docScope,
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

/**
 * The `document` branch of every report reader. Same row shapes as the old
 * branches in queries.ts, which merges both. Rows of one organisation only.
 */

const day = (d: Date) => d.toISOString().slice(0, 10);
const bucketRows = (rows: Record<string, unknown>[]): TimeBucketRow[] =>
  rows.map((r) => ({
    bucket: String(r.bucket).slice(0, 10),
    total: Number(r.total),
  }));

export async function docRevenue(
  orgId: string,
  start: Date,
  end: Date,
  db: DbInstance,
) {
  const r = rowsOf(
    await db.execute(sql`
      SELECT COALESCE(SUM(${signSql} * ${docNet}), 0) AS total,
        COUNT(*) FILTER (WHERE ${signSql} > 0)::int AS count
      FROM document d
      WHERE ${docScope("sale", orgId, day(start), day(end))} AND ${revenueCounts}`),
  )[0];
  return { total: Number(r?.total ?? 0), count: Number(r?.count ?? 0) };
}

export async function docRevenueByClient(
  orgId: string,
  start: Date,
  end: Date,
  db: DbInstance,
): Promise<RevenueByCientRow[]> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT d.contact_id,
        (array_agg(COALESCE(d.counterparty_name, '') ORDER BY (${signSql} > 0) DESC, d.issue_date DESC, d.id))[1] AS display_name,
        SUM(${signSql} * ${docNet}) AS total,
        COUNT(*) FILTER (WHERE ${signSql} > 0)::int AS invoice_count
      FROM document d
      WHERE ${docScope("sale", orgId, day(start), day(end))} AND ${revenueCounts}
      GROUP BY d.contact_id`),
  );
  return rows.map((r) => ({
    contactId: String(r.contact_id ?? ""),
    displayName: String(r.display_name),
    total: Number(r.total),
    invoiceCount: Number(r.invoice_count),
  }));
}

export async function docRevenueByPeriod(
  orgId: string,
  start: Date,
  end: Date,
  bucket: "day" | "week" | "month",
  db: DbInstance,
) {
  return bucketRows(
    rowsOf(
      await db.execute(sql`
        SELECT date_trunc(${bucket}, d.issue_date::timestamp) AS bucket,
          SUM(${signSql} * ${docNet}) AS total
        FROM document d
        WHERE ${docScope("sale", orgId, day(start), day(end))} AND ${revenueCounts}
        GROUP BY 1`),
    ),
  );
}

const expenseAmount = (reclaimsVat: boolean): SQL =>
  reclaimsVat ? docNet : docGross;

export async function docExpenseTotal(
  orgId: string,
  start: Date,
  end: Date,
  reclaimsVat: boolean,
  db: DbInstance,
) {
  const r = rowsOf(
    await db.execute(sql`
      SELECT COALESCE(SUM(${signSql} * ${expenseAmount(reclaimsVat)}), 0) AS total, COUNT(*)::int AS count
      FROM document d
      WHERE ${docScope("purchase", orgId, day(start), day(end))} AND ${purchaseCounts}`),
  )[0];
  return { total: Number(r?.total ?? 0), count: Number(r?.count ?? 0) };
}

export async function docExpensesByCategory(
  orgId: string,
  start: Date,
  end: Date,
  reclaimsVat: boolean,
  db: DbInstance,
): Promise<Omit<ExpenseByCategoryRow, "percentage">[]> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT d.category_id, COALESCE(ec.name, 'Uncategorized') AS category,
        COALESCE(SUM(${signSql} * ${expenseAmount(reclaimsVat)}), 0) AS total, COUNT(*)::int AS count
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

export async function docExpensesByPeriod(
  orgId: string,
  start: Date,
  end: Date,
  bucket: "day" | "week" | "month",
  reclaimsVat: boolean,
  db: DbInstance,
) {
  return bucketRows(
    rowsOf(
      await db.execute(sql`
        SELECT date_trunc(${bucket}, d.issue_date::timestamp) AS bucket,
          COALESCE(SUM(${signSql} * ${expenseAmount(reclaimsVat)}), 0) AS total
        FROM document d
        WHERE ${docScope("purchase", orgId, day(start), day(end))} AND ${purchaseCounts}
        GROUP BY 1`),
    ),
  );
}

// Owed: issued invoices and debit notes with an open balance (issued credits taken off).
const OPEN = openBalanceSql("d");
const owed = (orgId: string): SQL =>
  sql`${docScope("sale", orgId, null, null, OWED_KINDS)} AND d.status = 'issued' AND ${OPEN} > 0`;

export async function docOutstanding(
  orgId: string,
  today: string | undefined,
  db: DbInstance,
) {
  const t = today ? sql`${today}::date` : sql`CURRENT_DATE`;
  const r = rowsOf(
    await db.execute(sql`
      SELECT COALESCE(SUM(${OPEN} * d.exchange_rate), 0) AS total, COUNT(*)::int AS count,
        COALESCE(SUM(CASE WHEN d.due_date < ${t} THEN ${OPEN} * d.exchange_rate ELSE 0 END), 0) AS overdue_total,
        COALESCE(SUM(CASE WHEN d.due_date < ${t} THEN 1 ELSE 0 END), 0)::int AS overdue_count
      FROM document d WHERE ${owed(orgId)}`),
  )[0];
  return {
    total: Number(r?.total ?? 0),
    count: Number(r?.count ?? 0),
    overdueTotal: Number(r?.overdue_total ?? 0),
    overdueCount: Number(r?.overdue_count ?? 0),
  };
}

export async function docOutstandingAgeing(
  orgId: string,
  today: string,
  db: DbInstance,
): Promise<AgeingBucketRow[]> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT CASE
          WHEN d.due_date IS NULL THEN 'no_due_date'
          WHEN d.due_date >= ${today}::date THEN 'not_due'
          WHEN (${today}::date - d.due_date) <= 30 THEN 'overdue_1_30'
          WHEN (${today}::date - d.due_date) <= 60 THEN 'overdue_31_60'
          WHEN (${today}::date - d.due_date) <= 90 THEN 'overdue_61_90'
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
      SELECT d.id, d.number, d.contact_id, d.counterparty_name, d.issue_date, d.due_date, d.currency_code,
        ${OPEN} AS balance_original, ${OPEN} * d.exchange_rate AS balance,
        CASE WHEN d.due_date IS NULL THEN 0 ELSE GREATEST(${opts.today}::date - d.due_date, 0) END AS days_overdue
      FROM document d WHERE ${owed(orgId)} ${late}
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
      contactName:
        r.counterparty_name == null ? "" : String(r.counterparty_name),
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
export async function docVat(
  side: "sale" | "purchase",
  orgId: string,
  start: Date,
  end: Date,
  db: DbInstance,
): Promise<VatLineRow[]> {
  const counts = side === "sale" ? revenueCounts : purchaseCounts;
  const rows = rowsOf(
    await db.execute(sql`
      SELECT COALESCE(t.rate, 0) AS tax_rate,
        SUM(${signSql} * COALESCE(t.base_amount, l.net_amount) * d.exchange_rate) AS taxable_base,
        SUM(${signSql} * COALESCE(t.amount, 0) * d.exchange_rate) AS vat_amount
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
