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
  if (!url) throw new Error("[e2e] no database url for the suggestion rows");
  return url;
}

export const SUGGESTION = {
  olderNumber: "SUG-OLD",
  fileName: "suggestion-record.pdf",
};

/**
 * Seeds one "Possibly the same as" card for the user's organisation: an older
 * expense, a draft booked from a record with no number (the record is linked
 * to it and its file is on it) and the card. `tag` keeps two seeds apart.
 * Returns the draft's and the older expense's numbers.
 */
export async function seedSuggestion(
  email: string,
  tag: string,
): Promise<{ older: string; draft: string }> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;
    const older = `E2E-${tag}-OLD`;
    const draft = `E2E-${tag}-NEW`;

    const [olderRow] = await sql`
      INSERT INTO expense (org_id, expense_number, supplier_invoice_number,
        expense_date, total, subtotal, tax_amount, contact_name, source)
      VALUES (${orgId}, ${older}, ${SUGGESTION.olderNumber}, '2031-05-07',
        '100.00', '100.00', '0.00', 'Suggest Supplier', 'manual')
      RETURNING id`;
    const [draftRow] = await sql`
      INSERT INTO expense (org_id, expense_number, expense_date, total,
        subtotal, tax_amount, contact_name, source, updated_at)
      VALUES (${orgId}, ${draft}, '2031-05-10', '90.00', '90.00', '0.00',
        'Suggest Supplier', 'mydata', '2031-05-10 10:00:00')
      RETURNING id`;
    const [record] = await sql`
      INSERT INTO inbound_document (org_id, country_code, kind, source,
        direction, external_ref, counterparty_name, amount, currency,
        issue_date, status, matched_expense_id, link_method, file_path,
        file_name, mime_type, file_size, content_sha256)
      VALUES (${orgId}, 'GR', 'invoice', 'mydata_received', 'purchase',
        ${`SEED-SUG-${tag}`}, 'Suggest Supplier', '90.00', 'EUR',
        '2031-05-10', 2, ${draftRow.id}, 'new',
        ${`${orgId}/sources/sug-${tag}.pdf`}, ${SUGGESTION.fileName},
        'application/pdf', 10, ${tag === "A" ? "c".repeat(64) : "d".repeat(64)})
      RETURNING id`;
    await sql`
      INSERT INTO expense_attachment (expense_id, file_path, file_name,
        mime_type, file_size, file_hash, ai_status, inbound_document_id,
        provenance)
      VALUES (${draftRow.id}, ${`${orgId}/sources/sug-${tag}.pdf`},
        ${SUGGESTION.fileName}, 'application/pdf', 10,
        ${tag === "A" ? "c".repeat(64) : "d".repeat(64)}, 'completed',
        ${record.id}, 'original')`;
    await sql`
      INSERT INTO document_flag (org_id, kind, expense_id, related_expense_id,
        inbound_document_id, detail_json)
      VALUES (${orgId}, 'suggested_match', ${draftRow.id}, ${olderRow.id},
        ${record.id},
        ${sql.json({ documentAmount: "90.00", canonicalAmount: "100.00", reason: "suggested", draftUpdatedAt: "2031-05-10T10:00:00.000Z" })})`;
    return { older, draft };
  } finally {
    await sql.end();
  }
}
