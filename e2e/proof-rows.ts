import { createRequire } from "node:module";
import path from "node:path";

// Mail files as the reader leaves them: what it read is on the record, so no
// AI provider and no worker is needed.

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
  if (!url) throw new Error("[e2e] no database url for the mail rows");
  return url;
}

/** All the seeded files are dated in this month. */
export const MAIL_PERIOD = { from: "2025-06-01", to: "2025-06-30" };

export type MailRow = {
  file: string;
  amount: string;
  kind?: "invoice" | "receipt";
  /** A supplier contact with this tax ID is made; without one nobody is named. */
  supplier?: { name: string; taxId: string };
  /** What the reader kept from the file. */
  read?: { paidProof?: string; quote?: string };
};

export async function seedMail(email: string, rows: MailRow[]): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;

    for (const row of rows) {
      if (row.supplier) {
        await sql`
          INSERT INTO contact (org_id, type, display_name, vat_number)
          SELECT ${orgId}, 'supplier', ${row.supplier.name}, ${row.supplier.taxId}
          WHERE NOT EXISTS (
            SELECT 1 FROM contact
            WHERE org_id = ${orgId} AND vat_number = ${row.supplier.taxId})`;
      }
      await sql`
        INSERT INTO inbound_document (org_id, country_code, kind, source,
          direction, external_ref, counterparty_name, counterparty_tax_id,
          amount, currency, issue_date, status, build_failure, fetched_at,
          file_name, mime_type, raw_payload_json)
        VALUES (${orgId}, 'GR', ${row.kind ?? "invoice"}, 'mailbox', 'purchase',
          ${`SEED-PROOF-${row.file}`}, ${row.supplier?.name ?? null},
          ${row.supplier?.taxId ?? null}, ${row.amount}, 'EUR', '2025-06-12', 1,
          ${row.supplier ? null : "supplier_required"}, now(), ${row.file},
          'application/pdf',
          ${sql.json({ read: { state: "done", ...row.read }, mail: { date: "2025-06-12" } })})`;
    }
  } finally {
    await sql.end();
  }
}
