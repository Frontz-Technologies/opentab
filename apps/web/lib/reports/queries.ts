import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  REVENUE_INVOICE_STATUSES,
  REVENUE_CREDIT_NOTE_STATUSES,
  OUTSTANDING_INVOICE_STATUSES,
} from "./basis";
import {
  inList,
  rowsOf,
  netBaseAmount,
  grossBaseAmount,
  invoiceCounts,
  creditNoteCounts,
  openBalance,
} from "./sql";
import type { DbInstance } from "./sql";
import { getCountryProvider } from "@/lib/country";
import { resolveReclaimsVat } from "./vat-status";
import * as doc from "./document-queries";
import { docNet } from "./document-sql";
import {
  mergeBuckets,
  mergeCategories,
  mergeClients,
  mergeOwed,
  mergeVat,
} from "./document-merge";
import type {
  RevenueByCientRow,
  TimeBucketRow,
  ExpenseByCategoryRow,
  VatLineRow,
  AgeingBucketName,
  AgeingBucketRow,
  OutstandingInvoiceRow,
} from "./types";

// Status lists come from ./basis, the single place that says what counts.
const REVENUE_INVOICE_IN = inList(REVENUE_INVOICE_STATUSES);
const REVENUE_CREDIT_NOTE_IN = inList(REVENUE_CREDIT_NOTE_STATUSES);

const OPEN_BALANCE = openBalance("invoice");

// One definition of "unpaid", used by every outstanding query.
const outstandingFilter = (orgId: string) => sql`
  org_id = ${orgId}
  AND status IN (${inList(OUTSTANDING_INVOICE_STATUSES)})
  AND ${OPEN_BALANCE} > 0`;

// Revenue is net of VAT: invoices minus credit notes, statuses in ./basis.
// Cancelled documents drop out on both sides, except a cancelled invoice
// credited in full: it counts in its own period, its credit notes in theirs.
// Amounts multiply by the row's snapshotted exchange_rate; legacy rows use 1.
export async function getRevenue(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
): Promise<{ total: number; count: number }> {
  const q = { orgId, start, end, db: dbInstance };
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
  const [invResult, cnResult, docs] = await Promise.all([
    dbInstance.execute(sql`
      SELECT COALESCE(SUM(${netBaseAmount()}), 0) AS total, COUNT(*)::int AS count
      FROM invoice
      WHERE org_id = ${orgId}
        AND ${invoiceCounts("invoice", REVENUE_INVOICE_IN)}
        AND issue_date BETWEEN ${startDate} AND ${endDate}
    `),
    dbInstance.execute(sql`
      SELECT COALESCE(SUM(${netBaseAmount()}), 0) AS credits
      FROM credit_note
      WHERE org_id = ${orgId}
        AND status IN (${REVENUE_CREDIT_NOTE_IN})
        AND ${creditNoteCounts("credit_note")}
        AND issue_date BETWEEN ${startDate} AND ${endDate}
    `),
    doc.docTotal("sale", q, docNet),
  ]);
  const invRow = rowsOf(invResult)[0] ?? { total: 0, count: 0 };
  const cnRow = rowsOf(cnResult)[0] ?? { credits: 0 };
  return {
    total: Number(invRow.total) - Number(cnRow.credits) + docs.total,
    count: Number(invRow.count) + docs.count,
  };
}

export async function getRevenueByClient(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
  { limit = 10 }: { limit?: number } = {},
): Promise<RevenueByCientRow[]> {
  const q = { orgId, start, end, db: dbInstance };
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
  const docRows = await doc.docRevenueByClient(q);
  // The cut comes after both stores are summed: the old rows come unlimited then.
  const cut = docRows.length > 0 ? 1e9 : limit;
  const result = await dbInstance.execute(sql`
    WITH inv AS (
      SELECT contact_id,
        (array_agg(contact_name ORDER BY issue_date DESC, id))[1] AS contact_name,
        SUM(${netBaseAmount()}) AS total, COUNT(*)::int AS invoice_count
      FROM invoice
      WHERE org_id = ${orgId}
        AND ${invoiceCounts("invoice", REVENUE_INVOICE_IN)}
        AND issue_date BETWEEN ${startDate} AND ${endDate}
      GROUP BY contact_id
    ),
    cn AS (
      SELECT contact_id,
        (array_agg(contact_name ORDER BY issue_date DESC, id))[1] AS contact_name,
        SUM(${netBaseAmount()}) AS credits
      FROM credit_note
      WHERE org_id = ${orgId}
        AND status IN (${REVENUE_CREDIT_NOTE_IN})
        AND ${creditNoteCounts("credit_note")}
        AND issue_date BETWEEN ${startDate} AND ${endDate}
      GROUP BY contact_id
    )
    -- FULL join: a client with only a credit note in the period still appears
    -- (negative total), so the rows always add up to getRevenue's total. The
    -- LIMIT is applied after the sort, so such a client falls into the tail.
    SELECT COALESCE(inv.contact_id, cn.contact_id) AS contact_id,
      COALESCE(inv.contact_name, cn.contact_name) AS display_name,
      (COALESCE(inv.total, 0) - COALESCE(cn.credits, 0)) AS total,
      COALESCE(inv.invoice_count, 0) AS invoice_count
    FROM inv
    FULL OUTER JOIN cn ON cn.contact_id = inv.contact_id
    ORDER BY (COALESCE(inv.total, 0) - COALESCE(cn.credits, 0)) DESC,
      COALESCE(inv.contact_id, cn.contact_id)
    LIMIT ${Math.trunc(cut)}
  `);
  const rows = rowsOf(result);
  return mergeClients(
    rows.map(
      (r) =>
        ({
          contactId: r.contact_id as string,
          displayName: r.display_name as string,
          total: Number(r.total),
          invoiceCount: Number(r.invoice_count),
        }) satisfies RevenueByCientRow,
    ),
    docRows,
    limit,
  );
}

export async function getRevenueByPeriod(
  orgId: string,
  start: Date,
  end: Date,
  bucket: "day" | "week" | "month",
  dbInstance: DbInstance = db,
): Promise<TimeBucketRow[]> {
  const q = { orgId, start, end, db: dbInstance };
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
  const docRows = await doc.docPeriod("sale", q, bucket, docNet);
  const result = await dbInstance.execute(sql`
    WITH inv AS (
      SELECT date_trunc(${bucket}, issue_date::timestamp) AS bucket,
        SUM(${netBaseAmount()}) AS total
      FROM invoice
      WHERE org_id = ${orgId}
        AND ${invoiceCounts("invoice", REVENUE_INVOICE_IN)}
        AND issue_date BETWEEN ${startDate} AND ${endDate}
      GROUP BY bucket
    ),
    cn AS (
      SELECT date_trunc(${bucket}, issue_date::timestamp) AS bucket,
        SUM(${netBaseAmount()}) AS credits
      FROM credit_note
      WHERE org_id = ${orgId}
        AND status IN (${REVENUE_CREDIT_NOTE_IN})
        AND ${creditNoteCounts("credit_note")}
        AND issue_date BETWEEN ${startDate} AND ${endDate}
      GROUP BY bucket
    )
    SELECT COALESCE(inv.bucket, cn.bucket) AS bucket,
      (COALESCE(inv.total, 0) - COALESCE(cn.credits, 0)) AS total
    FROM inv
    FULL OUTER JOIN cn ON inv.bucket = cn.bucket
    ORDER BY bucket
  `);
  const rows = rowsOf(result);
  return mergeBuckets(
    rows.map((r) => ({
      bucket: String(r.bucket).slice(0, 10),
      total: Number(r.total),
    })),
    docRows,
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
  const q = { orgId, start, end, db: dbInstance };
  const reclaims = await resolveReclaimsVat(orgId, dbInstance);
  const amount = expenseAmount(reclaims);
  const docs = await doc.docTotal("purchase", q, doc.expenseAmount(reclaims));
  const result = await dbInstance.execute(sql`
    SELECT COALESCE(SUM(${amount}), 0) AS total, COUNT(*)::int AS count
    FROM expense
    WHERE org_id = ${orgId}
      AND expense_date BETWEEN ${start.toISOString().slice(0, 10)} AND ${end.toISOString().slice(0, 10)}
  `);
  const row = rowsOf(result)[0] ?? { total: 0, count: 0 };
  return {
    total: Number(row.total) + docs.total,
    count: Number(row.count) + docs.count,
  };
}

export async function getExpensesByCategory(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
): Promise<ExpenseByCategoryRow[]> {
  const q = { orgId, start, end, db: dbInstance };
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
  const reclaims = await resolveReclaimsVat(orgId, dbInstance);
  const amount = expenseAmount(reclaims, "e");
  const docRows = await doc.docExpensesByCategory(q, reclaims);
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
  return mergeCategories(
    rowsOf(result).map((r) => ({
      categoryId: (r.category_id as string) ?? "",
      category: r.category as string,
      total: Number(r.total),
      count: Number(r.count),
    })),
    docRows,
  );
}

// `today` (YYYY-MM-DD) replaces the database date for "overdue", so a caller
// can use the user's own calendar day. Without it the behaviour is unchanged.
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
  const todaySql = today ? sql`${today}::date` : sql`CURRENT_DATE`;
  const docs = doc.owedTotals(
    await doc.docOutstandingAgeing(orgId, today, dbInstance),
  );
  const result = await dbInstance.execute(sql`
    SELECT
      COALESCE(SUM(${OPEN_BALANCE} * exchange_rate::numeric), 0) AS total,
      COUNT(*)::int AS count,
      COALESCE(SUM(CASE WHEN due_date < ${todaySql} THEN ${OPEN_BALANCE} * exchange_rate::numeric ELSE 0 END), 0) AS overdue_total,
      COALESCE(SUM(CASE WHEN due_date < ${todaySql} THEN 1 ELSE 0 END), 0)::int AS overdue_count
    FROM invoice
    WHERE ${outstandingFilter(orgId)}
  `);
  const row = rowsOf(result)[0] ?? {
    total: 0,
    overdue_total: 0,
    count: 0,
    overdue_count: 0,
  };
  return {
    total: Number(row.total) + docs.total,
    overdueTotal: Number(row.overdue_total) + docs.overdueTotal,
    count: Number(row.count) + docs.count,
    overdueCount: Number(row.overdue_count) + docs.overdueCount,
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
  const result = await dbInstance.execute(sql`
    SELECT
      CASE
        WHEN due_date IS NULL THEN 'no_due_date'
        WHEN due_date >= ${today}::date THEN 'not_due'
        WHEN (${today}::date - due_date) <= 30 THEN 'overdue_1_30'
        WHEN (${today}::date - due_date) <= 60 THEN 'overdue_31_60'
        WHEN (${today}::date - due_date) <= 90 THEN 'overdue_61_90'
        ELSE 'overdue_over_90'
      END AS bucket,
      COALESCE(SUM(${OPEN_BALANCE} * exchange_rate::numeric), 0) AS total,
      COUNT(*)::int AS count
    FROM invoice
    WHERE ${outstandingFilter(orgId)}
    GROUP BY 1
  `);
  const byName = new Map(rowsOf(result).map((r) => [String(r.bucket), r]));
  const docBy = new Map(
    (await doc.docOutstandingAgeing(orgId, today, dbInstance)).map((r) => [
      r.bucket,
      r,
    ]),
  );
  return AGEING_ORDER.map((bucket) => {
    const r = byName.get(bucket);
    return {
      bucket,
      total: (r ? Number(r.total) : 0) + (docBy.get(bucket)?.total ?? 0),
      count: (r ? Number(r.count) : 0) + (docBy.get(bucket)?.count ?? 0),
    };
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
  const upTo = opts.offset + opts.limit;
  const docs = await doc.docOutstandingList(
    orgId,
    { ...opts, offset: 0, limit: upTo },
    dbInstance,
  );
  // Both lists are cut after the merge: the old one then comes from the start.
  const merged = docs.total > 0;
  const overdueOnly =
    opts.filter === "overdue" ? sql`AND due_date < ${opts.today}::date` : sql``;
  const [result, countResult] = await Promise.all([
    dbInstance.execute(sql`
    SELECT id, invoice_number, contact_id, contact_name, issue_date, due_date,
      currency_code,
      ${OPEN_BALANCE} AS balance_original,
      ${OPEN_BALANCE} * exchange_rate::numeric AS balance,
      CASE WHEN due_date IS NULL THEN 0
        ELSE GREATEST(${opts.today}::date - due_date, 0) END AS days_overdue
    FROM invoice
    WHERE ${outstandingFilter(orgId)}
      ${overdueOnly}
    ORDER BY due_date ASC NULLS LAST, id ASC
    LIMIT ${Math.trunc(merged ? upTo : opts.limit)} OFFSET ${merged ? 0 : Math.trunc(opts.offset)}
  `),
    // Counted apart so a page past the end still reports the real total.
    dbInstance.execute(sql`
    SELECT COUNT(*)::int AS total
    FROM invoice
    WHERE ${outstandingFilter(orgId)}
      ${overdueOnly}
  `),
  ]);
  const rows = rowsOf(result);
  return mergeOwed(
    {
      rows: rows.map((r) => ({
        id: String(r.id),
        invoiceNumber:
          r.invoice_number == null ? null : String(r.invoice_number),
        contactId: r.contact_id == null ? null : String(r.contact_id),
        contactName: r.contact_name == null ? "" : String(r.contact_name),
        issueDate: String(r.issue_date).slice(0, 10),
        dueDate: r.due_date == null ? null : String(r.due_date).slice(0, 10),
        currencyCode: String(r.currency_code),
        balanceOriginal: Number(r.balance_original),
        balance: Number(r.balance),
        daysOverdue: Number(r.days_overdue),
      })),
      total: Number(rowsOf(countResult)[0]?.total ?? 0),
    },
    docs,
    opts.offset,
    opts.limit,
  );
}

// VAT per rate: revenue invoices minus revenue credit notes by their own date.
// Base is net (line_total - tax_amount), so base + VAT equals line totals.
export async function getOutputVat(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
): Promise<VatLineRow[]> {
  const q = { orgId, start, end, db: dbInstance };
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
  const docRows = await doc.docVat("sale", q);
  const result = await dbInstance.execute(sql`
    WITH lines AS (
      SELECT ii.tax_rate,
        (ii.line_total::numeric - ii.tax_amount::numeric) * i.exchange_rate::numeric AS base,
        ii.tax_amount::numeric * i.exchange_rate::numeric AS vat
      FROM invoice_item ii
      JOIN invoice i ON i.id = ii.invoice_id
      WHERE i.org_id = ${orgId}
        AND ${invoiceCounts("i", REVENUE_INVOICE_IN)}
        AND i.issue_date BETWEEN ${startDate} AND ${endDate}
      UNION ALL
      SELECT ci.tax_rate,
        -(ci.line_total::numeric - ci.tax_amount::numeric) * c.exchange_rate::numeric,
        -ci.tax_amount::numeric * c.exchange_rate::numeric
      FROM credit_note_item ci
      JOIN credit_note c ON c.id = ci.credit_note_id
      WHERE c.org_id = ${orgId}
        AND c.status IN (${REVENUE_CREDIT_NOTE_IN})
        AND ${creditNoteCounts("c")}
        AND c.issue_date BETWEEN ${startDate} AND ${endDate}
    )
    SELECT tax_rate, COALESCE(SUM(base), 0) AS taxable_base,
      COALESCE(SUM(vat), 0) AS vat_amount
    FROM lines
    GROUP BY tax_rate
    ORDER BY tax_rate DESC
  `);
  const rows = rowsOf(result);
  return mergeVat(
    rows.map((r) => ({
      rate: Number(r.tax_rate),
      label: `${Number(r.tax_rate)}%`,
      taxableBase: Number(r.taxable_base),
      vatAmount: Number(r.vat_amount),
    })),
    docRows,
  );
}

export async function getInputVat(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance = db,
): Promise<VatLineRow[]> {
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
  const docRows = await doc.docVat("purchase", {
    orgId,
    start,
    end,
    db: dbInstance,
  });
  // Known rates: the country's own, and any rate on this org's documents.
  const countryResult = await dbInstance.execute(
    sql`SELECT country_code FROM organisation WHERE id = ${orgId}`,
  );
  const country = rowsOf(countryResult)[0]?.country_code;
  const countryRates = getCountryProvider(
    typeof country === "string" ? country : null,
  ).vatRates.map((v) => Number(v.rate));
  const countryRatesSql = sql.raw(
    `ARRAY[${countryRates.filter(Number.isFinite).join(", ")}]::numeric[]`,
  );
  const result = await dbInstance.execute(sql`
    WITH known AS (
      SELECT unnest(${countryRatesSql}) AS rate, 0 AS src
      UNION
      SELECT ei.tax_rate::numeric, 1 FROM expense_item ei
        JOIN expense e ON e.id = ei.expense_id WHERE e.org_id = ${orgId}
      UNION
      SELECT ii.tax_rate::numeric, 1 FROM invoice_item ii
        JOIN invoice i ON i.id = ii.invoice_id WHERE i.org_id = ${orgId}
      UNION
      SELECT t.rate::numeric, 1 FROM document_line_tax t
        WHERE t.org_id = ${orgId} AND t.tax_type = 'vat'
    ),
    lines AS (
      SELECT ei.tax_rate,
        (ei.line_total::numeric - ei.tax_amount::numeric) * e.exchange_rate::numeric AS base,
        ei.tax_amount::numeric * e.exchange_rate::numeric AS vat
      FROM expense_item ei
      JOIN expense e ON e.id = ei.expense_id
      WHERE e.org_id = ${orgId}
        AND e.expense_date BETWEEN ${startDate} AND ${endDate}
      UNION ALL
      -- An expense without lines (for example imported) counts from its
      -- header. The header has no rate, so it takes a known rate whose VAT on
      -- the base is within one cent of the header's tax (a small receipt
      -- rounds to 24.1% otherwise): the country's rates first, then the
      -- org's own, the nearest first. No such rate: tax / base, to 0.1. A
      -- header whose tax is not smaller than its total gives no row.
      SELECT CASE
          WHEN e.tax_amount::numeric = 0 THEN 0
          ELSE COALESCE(
            (SELECT k.rate FROM known k
              WHERE k.rate > 0
                AND ABS(e.tax_amount::numeric - (e.total::numeric - e.tax_amount::numeric) * k.rate / 100) <= 0.01
              ORDER BY k.src, ABS(e.tax_amount::numeric - (e.total::numeric - e.tax_amount::numeric) * k.rate / 100), k.rate
              LIMIT 1),
            ROUND(e.tax_amount::numeric / (e.total::numeric - e.tax_amount::numeric) * 100, 1))
          END,
        (e.total::numeric - e.tax_amount::numeric) * e.exchange_rate::numeric,
        e.tax_amount::numeric * e.exchange_rate::numeric
      FROM expense e
      WHERE e.org_id = ${orgId}
        AND e.expense_date BETWEEN ${startDate} AND ${endDate}
        AND e.tax_amount::numeric < e.total::numeric
        AND NOT EXISTS (SELECT 1 FROM expense_item x WHERE x.expense_id = e.id)
    )
    SELECT tax_rate, COALESCE(SUM(base), 0) AS taxable_base,
      COALESCE(SUM(vat), 0) AS vat_amount
    FROM lines
    GROUP BY tax_rate
    ORDER BY tax_rate DESC
  `);
  const rows = rowsOf(result);
  return mergeVat(
    rows.map((r) => ({
      rate: Number(r.tax_rate),
      label: `${Number(r.tax_rate)}%`,
      taxableBase: Number(r.taxable_base),
      vatAmount: Number(r.vat_amount),
    })),
    docRows,
  );
}

export async function getExpensesByPeriod(
  orgId: string,
  start: Date,
  end: Date,
  bucket: "day" | "week" | "month",
  dbInstance: DbInstance = db,
): Promise<TimeBucketRow[]> {
  const q = { orgId, start, end, db: dbInstance };
  const reclaims = await resolveReclaimsVat(orgId, dbInstance);
  const amount = expenseAmount(reclaims);
  const docRows = await doc.docPeriod(
    "purchase",
    q,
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
  return mergeBuckets(
    rows.map((r) => ({
      bucket: String(r.bucket).slice(0, 10),
      total: Number(r.total),
    })),
    docRows,
  );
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
