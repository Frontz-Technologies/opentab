import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

// Seeds for the refused-documents spec. Nothing here can reach a tax system:
// it only inserts the rows a refused send leaves, and nothing enqueues a job.

function loadPostgres() {
  const mod = createRequire(
    path.join(process.cwd(), "packages/db/package.json"),
  )("postgres");
  return mod.default ?? mod;
}

/** Local runs use the e2e database; CI sets only `DATABASE_URL`. */
function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e] no database url for the refused rows");
  const name = new URL(url).pathname.replace(/^\//, "");
  if (name !== "opentab_e2e" && name !== "opentab_dev") {
    throw new Error(`[e2e] refusing to seed database "${name}"`);
  }
  return url;
}

/**
 * Makes the user's organisation Greek with an active myDATA credential (the
 * key cannot be decrypted), then adds a sent credit note and a sent invoice,
 * each with one failed submission row holding the stored refusal codes.
 */
export async function seedRefusedDocuments(
  email: string,
  refusal: { creditNote: string; invoice: string },
  /** Set on the invoice row: a send that got no clear answer. */
  unclear = false,
): Promise<{ creditNoteId: string; invoiceId: string }> {
  const tag = randomUUID().slice(0, 8).toUpperCase();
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
    await sql`delete from country_integration_credential where org_id = ${orgId}`;
    await sql`
      insert into country_integration_credential
        (org_id, country_code, kind, is_active, config_json)
      values (${orgId}, 'GR', 'mydata', true, ${sql.json({
        aadeUserId: "e2e-user",
        subscriptionKey: "not-a-valid-ciphertext",
        environment: "sandbox",
      })})`;
    const today = new Date().toISOString().slice(0, 10);
    const [contact] = await sql`
      insert into contact (org_id, display_name)
      values (${orgId}, 'Example Client Ltd') returning id`;
    const [invoice] = await sql`
      insert into invoice
        (org_id, contact_id, contact_name, status, invoice_number, issue_date,
         due_date, subtotal, tax_amount, total, balance)
      values (${orgId}, ${contact.id}, 'Example Client Ltd', 2, ${`INV-${tag}`},
        ${today}, ${today}, '100.00', '10.00', '110.00', '110.00')
      returning id`;
    const [note] = await sql`
      insert into credit_note
        (org_id, contact_id, invoice_id, credit_note_number, status, issue_date,
         subtotal, tax_amount, total, contact_name, reason)
      values (${orgId}, ${contact.id}, ${invoice.id}, ${`CN-${tag}`}, 3, ${today},
        '100.00', '10.00', '110.00', 'Example Client Ltd', 'correction')
      returning id`;
    await sql`
      insert into country_integration_submission
        (org_id, country_code, kind, invoice_id, status, error_message,
         error_code, attempt_count)
      values (${orgId}, 'GR', 'mydata', ${invoice.id}, 4, ${refusal.invoice},
        ${unclear ? "SEND_UNCLEAR" : null}, ${unclear ? 1 : 0})`;
    await sql`
      insert into country_integration_submission
        (org_id, country_code, kind, credit_note_id, status, error_message)
      values (${orgId}, 'GR', 'mydata', ${note.id}, 4, ${refusal.creditNote})`;
    return {
      creditNoteId: note.id as string,
      invoiceId: invoice.id as string,
    };
  } finally {
    await sql.end();
  }
}
