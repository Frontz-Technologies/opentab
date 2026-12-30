import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { rowsOf, netBaseAmount, grossBaseAmount } from "./sql";
import type { DbInstance } from "./sql";
import * as doc from "./document-queries";
import { docNet } from "./document-sql";
import { mergeBuckets, mergeCategories } from "./document-merge";
import { inputVat } from "./input-vat";
import { resolveReclaimsVat } from "./vat-status";
import type {
  RevenueByCientRow,
  TimeBucketRow,
  ExpenseByCategoryRow,
  VatLineRow,
  AgeingBucketName,
  AgeingBucketRow,
  OutstandingInvoiceRow,
} from "./types";

// Revenue is net of VAT: invoices minus credit notes (rules in document-sql.ts).
// A void invoice drops out with its credits, except one credited in full: it
// counts in its own period, its credit notes in theirs.
export async function getRevenue(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
): Promise<{ total: number; count: number }> {
  return doc.docTotal("sale", { orgId, start, end, db: dbInstance }, docNet);
}

// A client with only a credit note in the period still appears (negative
// total), so the rows always add up to getRevenue's total. The limit is applied
// after the sort.
export async function getRevenueByClient(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
  { limit = 10 }: { limit?: number } = {},
): Promise<RevenueByCientRow[]> {
  const rows = await doc.docRevenueByClient({
    orgId,
    start,
    end,
    db: dbInstance,
  });
  const byText = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return rows
    .sort(
      (x, y) =>
        y.total - x.total ||
        byText(x.contactId, y.contactId) ||
        byText(x.displayName, y.displayName),
    )
    .slice(0, Math.trunc(limit));
}

export async function getRevenueByPeriod(
  orgId: string,
  start: Date,
  end: Date,
  bucket: "day" | "week" | "month",
  dbInstance: DbInstance = db,
): Promise<TimeBucketRow[]> {
  return doc.docPeriod(
    "sale",
    { orgId, start, end, db: dbInstance },
    bucket,
    docNet,
  );
}

// Expenses are shown without VAT only when the business reclaims it (see
// resolveReclaimsVat). Otherwise VAT paid is a cost and the full amount stays.
function expenseAmount(reclaimsVat: boolean, alias: "" | "e" = "") {
  return reclaimsVat ? netBaseAmount(alias) : grossBaseAmount(alias);
}

export async function getExpenseTotal(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
): Promise<{ total: number; count: number }> {
  const reclaims = await resolveReclaimsVat(orgId, dbInstance);
  const amount = expenseAmount(reclaims);
  const result = await dbInstance.execute(sql`
    SELECT COALESCE(SUM(${amount}), 0) AS total, COUNT(*)::int AS count
    FROM expense
    WHERE org_id = ${orgId}
      AND expense_date BETWEEN ${start.toISOString().slice(0, 10)} AND ${end.toISOString().slice(0, 10)}
  `);
  const row = rowsOf(result)[0] ?? { total: 0, count: 0 };
  const old = { total: Number(row.total), count: Number(row.count) };
  return doc.addTotal(
    "purchase",
    { orgId, start, end, db: dbInstance },
    doc.expenseAmount(reclaims),
    old,
  );
}

export async function getExpensesByCategory(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
): Promise<ExpenseByCategoryRow[]> {
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
  const reclaims = await resolveReclaimsVat(orgId, dbInstance);
  const amount = expenseAmount(reclaims, "e");
  const docRows = await doc.docExpensesByCategory(
    { orgId, start, end, db: dbInstance },
    reclaims,
  );
  const result = await dbInstance.execute(sql`
    SELECT e.category_id, COALESCE(ec.name, 'Uncategorized') AS category,
      COALESCE(SUM(${amount}), 0) AS total, COUNT(*)::int AS count
    FROM expense e
    LEFT JOIN expense_category ec
      ON ec.id = e.category_id AND ec.org_id = e.org_id
    WHERE e.org_id = ${orgId}
      AND e.expense_date BETWEEN ${startDate} AND ${endDate}
    GROUP BY e.category_id, ec.name
    ORDER BY SUM(${amount}) DESC
  `);
  const rows = rowsOf(result);
  const totalExpenses = rows.reduce((sum, r) => sum + Number(r.total), 0);
  const old = rows.map(
    (r) =>
      ({
        categoryId: (r.category_id as string) ?? "",
        category: r.category as string,
        total: Number(r.total),
        count: Number(r.count),
        percentage:
          totalExpenses > 0
            ? Math.round((Number(r.total) / totalExpenses) * 1000) / 10
            : 0,
      }) satisfies ExpenseByCategoryRow,
  );
  return mergeCategories(old, docRows);
}

// `today` (YYYY-MM-DD) replaces the database date for "overdue", so a caller
// can use the user's own calendar day. Without it the database date counts.
export async function getOutstanding(
  orgId: string,
  dbInstance: DbInstance = db,
  { today }: { today?: string } = {},
): Promise<{
  total: number;
  overdueTotal: number;
  count: number;
  overdueCount: number;
}> {
  const buckets = await doc.docOutstandingAgeing(orgId, today, dbInstance);
  const sum = (rows: AgeingBucketRow[], k: "total" | "count") =>
    rows.reduce((n, r) => n + r[k], 0);
  const late = buckets.filter((b) => b.bucket.startsWith("overdue"));
  return {
    total: sum(buckets, "total"),
    count: sum(buckets, "count"),
    overdueTotal: sum(late, "total"),
    overdueCount: sum(late, "count"),
  };
}

const AGEING_ORDER: AgeingBucketName[] = [
  "not_due",
  "overdue_1_30",
  "overdue_31_60",
  "overdue_61_90",
  "overdue_over_90",
  "no_due_date",
];

// Same filter as getOutstanding, split by how late the invoice is on `today`
// (YYYY-MM-DD). Always returns all six buckets, in AGEING_ORDER.
export async function getOutstandingAgeing(
  orgId: string,
  today: string,
  dbInstance: DbInstance = db,
): Promise<AgeingBucketRow[]> {
  const found = await doc.docOutstandingAgeing(orgId, today, dbInstance);
  return AGEING_ORDER.map((bucket) => {
    const r = found.find((f) => f.bucket === bucket);
    return { bucket, total: r?.total ?? 0, count: r?.count ?? 0 };
  });
}

// Unpaid invoices (same filter as getOutstanding), oldest due date first.
// `total` is the row count before limit and offset, so a caller can page.
export async function listOutstandingInvoices(
  orgId: string,
  opts: {
    today: string;
    filter: "all" | "overdue";
    limit: number;
    offset: number;
  },
  dbInstance: DbInstance = db,
): Promise<{ rows: OutstandingInvoiceRow[]; total: number }> {
  return doc.docOutstandingList(orgId, opts, dbInstance);
}

// VAT per rate: revenue invoices minus revenue credit notes by their own date.
export async function getOutputVat(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
): Promise<VatLineRow[]> {
  return doc.docVat("sale", { orgId, start, end, db: dbInstance });
}

export async function getExpensesByPeriod(
  orgId: string,
  start: Date,
  end: Date,
  bucket: "day" | "week" | "month",
  dbInstance: DbInstance = db,
): Promise<TimeBucketRow[]> {
  const reclaims = await resolveReclaimsVat(orgId, dbInstance);
  const amount = expenseAmount(reclaims);
  const docRows = await doc.docPeriod(
    "purchase",
    { orgId, start, end, db: dbInstance },
    bucket,
    doc.expenseAmount(reclaims),
  );
  const result = await dbInstance.execute(sql`
    SELECT date_trunc(${bucket}, expense_date::timestamp) AS bucket,
      COALESCE(SUM(${amount}), 0) AS total
    FROM expense
    WHERE org_id = ${orgId}
      AND expense_date BETWEEN ${start.toISOString().slice(0, 10)} AND ${end.toISOString().slice(0, 10)}
    GROUP BY bucket
    ORDER BY bucket
  `);
  const rows = rowsOf(result);
  const old = rows.map((r) => ({
    bucket: String(r.bucket).slice(0, 10),
    total: Number(r.total),
  }));
  return mergeBuckets(old, docRows);
}

export async function getCashFlowData(
  orgId: string,
  start: Date,
  end: Date,
  bucket: "day" | "week" | "month" = "day",
  dbInstance: DbInstance = db,
): Promise<{ revenue: TimeBucketRow[]; expenses: TimeBucketRow[] }> {
  const [revenue, expenses] = await Promise.all([
    getRevenueByPeriod(orgId, start, end, bucket, dbInstance),
    getExpensesByPeriod(orgId, start, end, bucket, dbInstance),
  ]);
  return { revenue, expenses };
}

// VAT per rate on the purchase side: the document rows read through the same
// shared docLineVat lookup as getOutputVat (each document its own lines, each
// line its own VAT row), merged with the expense side in input-vat.ts.
export const getInputVat = (
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
) => inputVat(orgId, start, end, dbInstance);
