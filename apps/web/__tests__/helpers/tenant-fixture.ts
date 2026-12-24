import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { TestDatabase } from "@opentab/db/test-utils";

export interface SeededOrg {
  orgId: string;
  userId: string;
  label: string;
}

/** A proposal for the seeded org: kept apart, a database at an older state has no such table. */
export async function seedProposal(db: TestDatabase, org: SeededOrg) {
  await db.execute(
    sql`insert into proposal (org_id, user_id, channel, actor_kind, capability, mcp_client_id, input, diff, expires_at) values (${org.orgId}, ${org.userId}, 'mcp', 'mcp_client', 'update_contact', 'client-1', '{}', '{}', now() + interval '7 days')`,
  );
}

/** Inserts one row in every org table for a new org. Run as the table owner. */
export async function seedOrg(
  db: TestDatabase,
  label: string,
): Promise<SeededOrg> {
  const orgId = randomUUID();
  const userId = `u-${label}`;
  const email = `user-${label}@example.test`;
  const name = `Contact ${label}`;
  const day = "2026-01-01";

  await db.execute(
    sql`insert into "user" (id, email, name) values (${userId}, ${email}, ${`User ${label}`})`,
  );
  await db.execute(
    sql`insert into organisation (id, name, slug) values (${orgId}, ${`Org ${label}`}, ${`org-${label}`})`,
  );
  await db.execute(
    sql`insert into org_membership (user_id, org_id) values (${userId}, ${orgId})`,
  );
  const contactRes = await db.execute(
    sql`insert into contact (org_id, display_name) values (${orgId}, ${name}) returning id`,
  );
  const contactId = contactRes.rows[0].id as string;
  await db.execute(
    sql`insert into product (org_id, name) values (${orgId}, ${`Product ${label}`})`,
  );
  await db.execute(
    sql`insert into expense_category (org_id, group_code, code, name) values (${orgId}, 'rent', ${`rent-${label}`}, ${`Rent ${label}`})`,
  );
  const invoiceRes = await db.execute(
    sql`insert into invoice (org_id, contact_id, issue_date, contact_name) values (${orgId}, ${contactId}, ${day}, ${name}) returning id`,
  );
  const invoiceId = invoiceRes.rows[0].id as string;
  await db.execute(
    sql`insert into credit_note (org_id, contact_id, invoice_id, issue_date, contact_name, reason) values (${orgId}, ${contactId}, ${invoiceId}, ${day}, ${name}, 'x')`,
  );
  await db.execute(
    sql`insert into quote (org_id, contact_id, quote_number, issue_date, contact_name) values (${orgId}, ${contactId}, ${`Q-${label}`}, ${day}, ${name})`,
  );
  await db.execute(
    sql`insert into expense (org_id, expense_number, expense_date) values (${orgId}, ${`E-${label}`}, ${day})`,
  );
  await db.execute(
    sql`insert into inbound_document (org_id, country_code, kind, direction) values (${orgId}, 'GR', 'invoice', 'purchase')`,
  );
  await db.execute(
    sql`insert into document_flag (org_id, kind) values (${orgId}, 'test')`,
  );
  await db.execute(
    sql`insert into invoice_number_sequence (org_id, type) values (${orgId}, 'invoice')`,
  );
  const documentRes = await db.execute(
    sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'invoice', 'sale', 'manual', 'opentab', 'issued', ${contactId}, ${day}, 'EUR', 1, '380', ${`D-${label}`}) returning id`,
  );
  const documentId = documentRes.rows[0].id as string;
  const lineRes = await db.execute(
    sql`insert into document_line (org_id, document_id, position, name, quantity, unit_price, net_amount) values (${orgId}, ${documentId}, 1, 'x', 1, 10, 10) returning id`,
  );
  await db.execute(
    sql`insert into document_line_tax (org_id, document_id, line_id, tax_type, category_code, rate, base_amount, amount) values (${orgId}, ${documentId}, ${lineRes.rows[0].id as string}, 'vat', 'S', 24, 10, 2.4)`,
  );
  const creditRes = await db.execute(
    sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, reason) values ('computed', ${orgId}, 'credit_note', 'sale', 'manual', 'opentab', 'draft', ${contactId}, ${day}, 'EUR', 1, '381', 'other') returning id`,
  );
  await db.execute(
    sql`insert into document_link (org_id, from_document_id, to_document_id, type) values (${orgId}, ${creditRes.rows[0].id as string}, ${documentId}, 'credits')`,
  );
  const paymentRes = await db.execute(
    sql`insert into payment (org_id, direction, paid_on, amount, currency_code, exchange_rate) values (${orgId}, 'in', ${day}, 10, 'EUR', 1) returning id`,
  );
  await db.execute(
    sql`insert into payment_allocation (org_id, payment_id, document_id, amount) values (${orgId}, ${paymentRes.rows[0].id as string}, ${documentId}, 1)`,
  );
  await db.execute(
    sql`insert into fiscal_period (org_id, starts_on, ends_on) values (${orgId}, ${day}, ${day})`,
  );
  const fileRes = await db.execute(
    sql`insert into file (org_id, storage_key, sha256, mime_type, size, original_name) values (${orgId}, ${`k/${label}`}, ${Buffer.from(label).toString("hex").padEnd(64, "0")}, 'application/pdf', 1, 'a.pdf') returning id`,
  );
  await db.execute(
    sql`insert into document_attachment (org_id, document_id, file_id, provenance) values (${orgId}, ${documentId}, ${fileRes.rows[0].id as string}, 'manual')`,
  );
  await db.execute(
    sql`insert into contact_identifier (org_id, contact_id, scheme, value) values (${orgId}, ${contactId}, 'vat', '123')`,
  );
  await db.execute(
    sql`insert into document_series (org_id, kind, prefix) values (${orgId}, 'invoice', 'INV-')`,
  );
  await db.execute(
    sql`insert into activities (org_id, entity_type, entity_id, type) values (${orgId}, 'invoice', ${invoiceId}, 'created')`,
  );
  await db.execute(
    sql`insert into ai_chat_thread (org_id, user_id, title, messages_json) values (${orgId}, ${userId}, ${`Thread ${label}`}, '[]')`,
  );
  await db.execute(sql`insert into ai_settings (org_id) values (${orgId})`);
  await db.execute(
    sql`insert into ai_usage (org_id, feature, provider, model, key_source, status) values (${orgId}, 'chat', 'test', 'm1', 'org', 'ok')`,
  );
  await db.execute(
    sql`insert into audit_event (org_id, actor_kind, user_id, channel, capability, entity, outcome) values (${orgId}, 'user', ${userId}, 'web', 'test', 'contact', 'ok')`,
  );
  await db.execute(
    sql`insert into idempotency_key (org_id, user_id, key, capability, input_hash) values (${orgId}, ${userId}, ${`key-${label}`}, 'test', 'h')`,
  );
  await db.execute(
    sql`insert into connector_sync_state (org_id, connector) values (${orgId}, 'test')`,
  );
  await db.execute(
    sql`insert into country_integration_credential (org_id, country_code, kind, config_json) values (${orgId}, 'GR', 'mydata', '{}'::jsonb)`,
  );
  await db.execute(
    sql`insert into country_integration_submission (org_id, country_code, kind) values (${orgId}, 'GR', 'invoice')`,
  );
  await db.execute(
    sql`insert into mailbox_account (org_id, preset, host, port, username, password_encrypted) values (${orgId}, 'custom', 'imap.example.test', 993, ${email}, 'x')`,
  );
  await db.execute(
    sql`insert into job_outbox (org_id, queue, payload) values (${orgId}, 'test', '{}'::jsonb)`,
  );
  await db.execute(
    sql`insert into accountant_package (org_id, period) values (${orgId}, '2026-01')`,
  );

  return { orgId, userId, label };
}
