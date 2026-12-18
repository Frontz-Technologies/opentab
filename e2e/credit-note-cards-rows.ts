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
  if (!url) throw new Error("[e2e] no database url for the card rows");
  return url;
}

export const CARD_NUMBERS = {
  creditNote: "CN-CARD-1",
  cancelledRecord: "CANCEL-CARD-1",
};

/**
 * Seeds two Inbox cards for the user's organisation: a number conflict on a
 * sale credit note that names its credit note, and a cancelled record with no
 * target. Returns the credit note's id.
 */
export async function seedCreditNoteCards(email: string): Promise<string> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;

    const [contact] = await sql`
      INSERT INTO contact (org_id, display_name)
      VALUES (${orgId}, 'Card Client') RETURNING id`;
    const [note] = await sql`
      INSERT INTO credit_note (org_id, contact_id, credit_note_number, status,
        issue_date, contact_name, reason, subtotal, tax_amount, total)
      VALUES (${orgId}, ${contact.id}, ${CARD_NUMBERS.creditNote}, 3,
        '2031-05-10', 'Card Client', 'return', '60.00', '0.00', '60.00')
      RETURNING id`;
    const record = async (number: string, amount: string) => {
      const [row] = await sql`
        INSERT INTO inbound_document (org_id, country_code, kind, source,
          direction, external_ref, document_number, counterparty_name, amount,
          currency, issue_date, status)
        VALUES (${orgId}, 'GR', 'credit_note', 'mydata_transmitted', 'sale',
          ${`SEED-${number}`}, ${number}, 'Card Client', ${amount}, 'EUR',
          '2031-05-10', 1)
        RETURNING id`;
      return row.id;
    };
    const conflict = await record(CARD_NUMBERS.creditNote, "50.00");
    await sql`
      INSERT INTO document_flag (org_id, kind, credit_note_id,
        inbound_document_id, detail_json)
      VALUES (${orgId}, 'number_conflict', ${note.id}, ${conflict},
        ${sql.json({ documentAmount: "50.00", canonicalAmount: "60.00", reason: "values_differ" })})`;
    const cancelled = await record(CARD_NUMBERS.cancelledRecord, "10.00");
    await sql`
      INSERT INTO document_flag (org_id, kind, inbound_document_id)
      VALUES (${orgId}, 'cancelled_in_source', ${cancelled})`;
    return note.id;
  } finally {
    await sql.end();
  }
}
