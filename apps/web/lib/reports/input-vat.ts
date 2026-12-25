import { sql } from "drizzle-orm";
import { getCountryProvider } from "@/lib/country";
import * as doc from "./document-queries";
import { mergeVat } from "./document-merge";
import { rowsOf, type DbInstance } from "./sql";
import type { VatLineRow } from "./types";

export async function inputVat(
  orgId: string,
  start: Date,
  end: Date,
  dbInstance: DbInstance,
): Promise<VatLineRow[]> {
  const q = { orgId, start, end, db: dbInstance };
  const docRows = await doc.docVat("purchase", q);
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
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
