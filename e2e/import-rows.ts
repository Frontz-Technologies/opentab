import { createRequire } from "node:module";
import path from "node:path";

// `postgres` belongs to packages/db, not the root; same loading as global-setup.
function loadPostgres() {
  const mod = createRequire(
    path.join(process.cwd(), "packages/db/package.json"),
  )("postgres");
  return mod.default ?? mod;
}

/** Local runs use the e2e database; CI sets only `DATABASE_URL`. */
function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e] no database url for the import rows");
  return url;
}

/**
 * Caches a USD to EUR rate for one date, so an import of a USD invoice never
 * calls the live rate provider.
 */
export async function seedUsdRate(date: string, rate: string): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    await sql`
      insert into fx_rate_cache (date, from_currency, to_currency, rate, source)
      values (${date}, 'USD', 'EUR', ${rate}, 'e2e')
      on conflict (date, from_currency, to_currency)
      do update set rate = excluded.rate`;
  } finally {
    await sql.end();
  }
}

/** The saved currency and rate of this user's organisation's invoices with these numbers. */
export async function invoicesByNumber(
  email: string,
  numbers: string[],
): Promise<{ number: string; currency: string; rate: string }[]> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const rows = await sql`
      select invoice_number, currency_code, exchange_rate from invoice
      where invoice_number = any(${numbers})
        and org_id in (
          select m.org_id from org_membership m
          join "user" u on u.id = m.user_id
          where u.email = ${email})`;
    return rows.map(
      (r: {
        invoice_number: string;
        currency_code: string;
        exchange_rate: string;
      }) => ({
        number: r.invoice_number,
        currency: r.currency_code,
        rate: r.exchange_rate,
      }),
    );
  } finally {
    await sql.end();
  }
}
