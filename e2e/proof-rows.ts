import { createRequire } from "node:module";
import path from "node:path";
import { seedItemFile } from "./item-file";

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
  isReceipt?: boolean;
  /** Who the file says is owed; without it nobody is named. */
  supplier?: string;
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
      // A name to show, no bytes: the specs never open it.
      const fileId = await seedItemFile(sql, { orgId, name: row.file });
      await sql`
        INSERT INTO inbox_item (org_id, kind, is_receipt, source,
          direction, external_ref, counterparty_name, amount, currency, issue_date, status, build_failure, fetched_at,
          file_id, raw_payload_json)
        VALUES (${orgId}, 'bill', ${row.isReceipt ?? false}, 'mailbox', 'purchase',
          ${`SEED-PROOF-${row.file}`}, ${row.supplier ?? null},
          ${row.amount}, 'EUR', '2025-06-12', 1,
          ${row.supplier ? null : "supplier_required"}, now(), ${fileId},
          ${sql.json({ read: { state: "done", ...row.read }, mail: { date: "2025-06-12" } })})`;
    }
  } finally {
    await sql.end();
  }
}
