import { createRequire } from "node:module";
import path from "node:path";

// Seed for the invoice-page QR spec. Nothing here can reach AADE: it only
// inserts rows, and nothing enqueues a job.

function loadPostgres() {
  const mod = createRequire(
    path.join(process.cwd(), "packages/db/package.json"),
  )("postgres");
  return mod.default ?? mod;
}

/** Local runs use the e2e database; CI sets only `DATABASE_URL`. */
function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e] no database url for the QR rows");
  const name = new URL(url).pathname.replace(/^\//, "");
  if (name !== "opentab_e2e" && name !== "opentab_dev") {
    throw new Error(`[e2e] refusing to seed database "${name}"`);
  }
  return url;
}

/**
 * Makes the test user's organisation Greek and adds a sent invoice with a
 * myDATA submission row (dummy MARK, optional QR link). Returns the invoice id.
 */
export async function seedInvoiceWithSubmission(
  email: string,
  opts: {
    number: string;
    status: number;
    qrUrl: string | null;
    credential?: "active" | "inactive" | "none";
    extra?: {
      status: number;
      errorMessage?: string;
      externalId?: string | null;
    }[];
  },
): Promise<string> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [membership] = await sql`
      select m.org_id from org_membership m
      join "user" u on u.id = m.user_id
      where u.email = ${email}`;
    if (!membership) throw new Error("[e2e] user has no organisation");
    const orgId = membership.org_id as string;
    await sql`update organisation set country_code = 'GR' where id = ${orgId}`;
    const credential = opts.credential ?? "active";
    if (credential !== "none") {
      await sql`
        delete from country_integration_credential where org_id = ${orgId}`;
      await sql`
        insert into country_integration_credential
          (org_id, country_code, kind, is_active, config_json)
        values (${orgId}, 'GR', 'mydata', ${credential === "active"},
          ${sql.json({
            aadeUserId: "e2e-user",
            subscriptionKey: "not-a-valid-ciphertext",
            environment: "production",
          })})`;
    }
    const [contact] = await sql`
      insert into contact (org_id, display_name)
      values (${orgId}, 'E2E QR client') returning id`;
    const [invoice] = await sql`
      insert into invoice
        (org_id, contact_id, contact_name, status, invoice_number,
         issue_date, due_date, subtotal, total, balance)
      values (${orgId}, ${contact.id}, 'E2E QR client', 2, ${opts.number},
        '2026-01-10', '2026-02-10', '100.00', '100.00', '100.00')
      returning id`;
    await sql`
      insert into country_integration_submission
        (org_id, country_code, kind, invoice_id, status, external_id, qr_url)
      values (${orgId}, 'GR', 'mydata', ${invoice.id}, ${opts.status},
        '400000000000001', ${opts.qrUrl})`;
    for (const row of opts.extra ?? []) {
      await sql`
        insert into country_integration_submission
          (org_id, country_code, kind, invoice_id, status, external_id,
           error_message)
        values (${orgId}, 'GR', 'mydata', ${invoice.id}, ${row.status},
          ${row.externalId ?? null}, ${row.errorMessage ?? null})`;
    }
    return invoice.id as string;
  } finally {
    await sql.end();
  }
}
