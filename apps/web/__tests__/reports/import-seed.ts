import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  getExpenseTotal,
  getExpensesByCategory,
  getInputVat,
  getOutputVat,
  getOutstanding,
  getOutstandingAgeing,
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
  listOutstandingInvoices,
} from "@/lib/reports/queries";

// A fresh bulk import: 1,000 documents written in one go, no ANALYZE afterwards.
// For g = 1..400: invoice g (every tenth void, every fifth part paid 50.00),
// credit note g for even g (124.00 against invoice g, so it settles it in full) and bill g.
// Every document is 100.00 net + 24.00 VAT on one line, dated within 2026.

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

export async function seedImport(db: Exec, orgId: string, contactId: string) {
  await db.execute(sql`
    INSERT INTO document (org_id, kind, direction, type_code, origin, issuer, status, number, contact_id,
      issue_date, due_date, reason, currency_code, exchange_rate, amounts_mode, line_net_total,
      tax_exclusive_total, vat_total, tax_inclusive_total, payable_total, paid_total, number_key)
    SELECT ${orgId}, k.kind, k.direction, k.type_code, 'manual', k.issuer, k.status, k.kind || '-' || g,
      CASE WHEN k.direction = 'sale' THEN ${contactId}::uuid END,
      DATE '2026-01-01' + (g % 300),
      CASE WHEN k.kind <> 'credit_note' THEN DATE '2026-01-15' + (g % 300) END,
      CASE WHEN k.kind = 'credit_note' THEN 'return' END, 'EUR', 1, 'recorded', 100, 100, 24, 124, 124,
      CASE WHEN g % 5 = 0 THEN 50 ELSE 0 END, k.kind || '-' || g
    FROM generate_series(1, 400) g
    CROSS JOIN LATERAL (VALUES
      ('invoice', 'sale', '380', 'opentab', CASE WHEN g % 10 = 0 THEN 'void' ELSE 'issued' END),
      ('credit_note', 'sale', '381', 'opentab', 'issued'),
      ('bill', 'purchase', '380', 'external', 'booked')) AS k(kind, direction, type_code, issuer, status)
    WHERE k.kind <> 'credit_note' OR g % 2 = 0`);
  await db.execute(sql`
    INSERT INTO document_link (org_id, from_document_id, to_document_id, type, amount)
    SELECT cn.org_id, cn.id, inv.id, 'credits', 124
    FROM document cn JOIN document inv ON inv.org_id = cn.org_id AND inv.kind = 'invoice'
      AND inv.number = 'invoice-' || split_part(cn.number, '-', 2)
    WHERE cn.kind = 'credit_note' AND cn.org_id = ${orgId}`);
  await db.execute(sql`
    INSERT INTO document_line (org_id, document_id, position, name, quantity, unit_price, net_amount)
    SELECT org_id, id, 1, 'L', 1, 100, 100 FROM document WHERE org_id = ${orgId}`);
  await db.execute(sql`
    INSERT INTO document_line_tax (org_id, document_id, line_id, tax_type, category_code, rate, base_amount, amount)
    SELECT org_id, document_id, id, 'vat', 'S', 24, 100, 24 FROM document_line WHERE org_id = ${orgId}`);
}

const S = new Date("2026-01-01T00:00:00Z");
const E = new Date("2026-12-31T00:00:00Z");

/**
 * Every report reader once, with its time in milliseconds and its result. The figures
 * of the seed above, by hand: 400 invoices (the 40 void ones are credited in full) less
 * 200 credits = 20,000.00 revenue; 400 bills = 40,000.00; the 200 odd invoices are owed,
 * 40 of them part paid: 40 * 74.00 + 160 * 124.00 = 22,800.00.
 */
export async function timeReaders(orgId: string, tx: Db) {
  const timings: Record<string, number> = {};
  const results: Record<string, unknown> = {};
  const run = async (name: string, fn: () => Promise<unknown>) => {
    const t0 = Date.now();
    results[name] = await fn();
    timings[name] = Date.now() - t0;
  };
  await run("revenue", () => getRevenue(orgId, S, E, tx));
  await run("clients", () => getRevenueByClient(orgId, S, E, tx));
  await run("revenuePeriod", () =>
    getRevenueByPeriod(orgId, S, E, "month", tx),
  );
  await run("expenseTotal", () => getExpenseTotal(orgId, S, E, tx));
  await run("categories", () => getExpensesByCategory(orgId, S, E, tx));
  await run("outputVat", () => getOutputVat(orgId, S, E, tx));
  await run("inputVat", () => getInputVat(orgId, S, E, tx));
  await run("outstanding", () =>
    getOutstanding(orgId, tx, { today: "2026-06-01" }),
  );
  await run("ageing", () => getOutstandingAgeing(orgId, "2026-06-01", tx));
  await run("list", () =>
    listOutstandingInvoices(
      orgId,
      { today: "2026-06-01", filter: "all", limit: 20, offset: 0 },
      tx,
    ),
  );
  return { timings, results };
}

export const SEED_FIGURES = {
  revenue: { total: 20000, count: 400 },
  expenseTotal: { total: 40000, count: 400 },
  owed: { total: 22800, count: 200 },
};
export const BOUND_MS = 800;
