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
  if (!url) throw new Error("[e2e] no database url for the credit rows");
  return url;
}

/**
 * Inserts a sent credit note against the invoice, as an import or a tax
 * authority sync could, so the invoice ends up credited above its total.
 * The form refuses such a credit note, so it can only be seeded.
 */
export async function seedSentCreditNote(
  invoiceId: string,
  total: string,
  number: string,
): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [inv] = await sql`
      select org_id, contact_id, contact_name from invoice
      where id = ${invoiceId}`;
    if (!inv) throw new Error("[e2e] invoice to credit not found");
    await sql`
      insert into credit_note
        (org_id, contact_id, invoice_id, credit_note_number, status,
         issue_date, contact_name, reason, subtotal, tax_amount, total)
      values
        (${inv.org_id}, ${inv.contact_id}, ${invoiceId}, ${number}, 3 /* SENT */,
         '2026-01-15', ${inv.contact_name}, 'return', ${total}, '0.00',
         ${total})`;
  } finally {
    await sql.end();
  }
}
