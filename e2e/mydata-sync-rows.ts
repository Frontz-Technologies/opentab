import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

// Seeds for the myDATA sync status spec. Nothing here can reach AADE: the key
// is not decryptable, and nothing enqueues a job.

function loadPostgres() {
  const mod = createRequire(
    path.join(process.cwd(), "packages/db/package.json"),
  )("postgres");
  return mod.default ?? mod;
}

/** Local runs use the e2e database; CI sets only `DATABASE_URL`. */
function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e] no database url for the myDATA sync rows");
  // The seeder deletes rows: never point it at anything but a test database.
  const name = new URL(url).pathname.replace(/^\//, "");
  if (name !== "opentab_e2e" && name !== "opentab_dev") {
    throw new Error(`[e2e] refusing to seed database "${name}"`);
  }
  return url;
}

/** Cursor as the app stores it; a unit test parses it with the real schema. */
export function cursorRow(
  startDate: string,
  environment: string,
  replayFrom: string | null = null,
) {
  return {
    v: 1,
    rev: 1,
    environment,
    accountKey: "e2e-account",
    startDate,
    baselineMark: "400000000000001",
    maxMarkSeen: "400000000000001",
    continuation: null,
    partial: false,
    attempts: {},
    replayFrom,
  };
}

/** Counts of one run, as the sync stores them. */
export function countsRow(over: Record<string, unknown> = {}) {
  return {
    created: 12,
    createdCredit: 0,
    linked: 3,
    flagged: 1,
    unmatched: 1,
    skipped: 0,
    beforeStart: 40,
    wouldCreate: 0,
    wouldLink: 0,
    ignored: {},
    rejected: [],
    failed: [],
    failedTotal: 0,
    rejectedTotal: 0,
    ...over,
  };
}

export interface MydataSeed {
  /** False: a Greek organisation that has not connected myDATA. */
  credential?: boolean;
  /** True: the credential exists but is switched off (not enabled). */
  inactive?: boolean;
  /** True: a credential but no sync state row yet. */
  neverSynced?: boolean;
  environment: "sandbox" | "production";
  /** Error code stored on the run, or null for a successful run. */
  lastError: string | null;
  received: ReturnType<typeof countsRow> | null;
  /** Replay point saved in the cursor. Any value switches the headline to "could not be read". */
  replayFrom?: string;
  /** Number of unmatched received documents, shown as waiting. */
  unmatchedDocuments: number;
}

/**
 * Makes the user's organisation Greek, gives it a credential that cannot be
 * decrypted, and writes the sync state of the received direction.
 */
export async function seedMydataStatus(
  email: string,
  seed: MydataSeed,
): Promise<void> {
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
    await sql`delete from connector_sync_state where org_id = ${orgId}`;
    await sql`delete from inbound_document where org_id = ${orgId}`;
    if (seed.credential === false) return;
    await sql`
      insert into country_integration_credential
        (org_id, country_code, kind, is_active, config_json)
      values (${orgId}, 'GR', 'mydata', ${!seed.inactive}, ${sql.json({
        aadeUserId: "e2e-user",
        subscriptionKey: "not-a-valid-ciphertext",
        environment: seed.environment,
      })})`;
    if (seed.neverSynced) return;
    const now = new Date();
    await sql`
      insert into connector_sync_state
        (org_id, connector, cursor_json, last_started_at, last_success_at,
         last_error, last_counts_json)
      values (${orgId}, 'mydata:received',
        ${sql.json(cursorRow("2026-01-01", seed.environment, seed.replayFrom ?? null))},
        ${new Date(now.getTime() - 13 * 60_000)},
        ${seed.lastError ? null : new Date(now.getTime() - 12 * 60_000)},
        ${seed.lastError}, ${seed.received ? sql.json(seed.received) : null})`;
    for (let i = 0; i < seed.unmatchedDocuments; i++) {
      await sql`
        insert into inbound_document
          (org_id, country_code, kind, direction, external_ref, status,
           raw_payload_json, issue_date)
        values (${orgId}, 'GR', 'invoice', 'purchase', ${`e2e-sync-${i}`}, 1, '{}'::jsonb,
          '2026-02-01')`;
    }
  } finally {
    await sql.end();
  }
}

export interface SeededInvoice {
  number: string;
  issueDate: string;
  total: string;
  origin: "external" | "opentab";
}

/**
 * Adds sent invoices (no items) to the user's organisation, as the sync or
 * the app would have created them. Nothing here submits anything.
 */
export async function seedSentInvoices(
  email: string,
  invoices: SeededInvoice[],
): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [membership] = await sql`
      select m.org_id from org_membership m
      join "user" u on u.id = m.user_id
      where u.email = ${email}`;
    if (!membership) throw new Error("[e2e] user has no organisation");
    const orgId = membership.org_id as string;
    const [contact] = await sql`
      insert into contact (org_id, display_name)
      values (${orgId}, 'E2E imported client') returning id`;
    for (const inv of invoices) {
      await sql`
        insert into invoice
          (org_id, contact_id, contact_name, status, invoice_number,
           issue_date, due_date, subtotal, total, balance, origin)
        values (${orgId}, ${contact.id}, 'E2E imported client', 2,
          ${inv.number}, ${inv.issueDate}, ${inv.issueDate}, ${inv.total},
          ${inv.total}, ${inv.total}, ${inv.origin})`;
    }
  } finally {
    await sql.end();
  }
}

/**
 * Adds what a sync of a received and an issued credit note leaves: a negative
 * expense linked to its stored document, and a read-only external credit note.
 * Nothing here submits anything.
 */
export async function seedSyncedCreditNotes(
  email: string,
): Promise<{ expenseId: string; creditNoteNumber: string }> {
  // Fresh numbers per call: a project or a retry seeds the same organisation again.
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const expenseNumber = `E2E-CN-EXP-${tag}`;
  const creditNoteNumber = `E2E-CN-SALE-${tag}`;
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [membership] = await sql`
      select m.org_id from org_membership m
      join "user" u on u.id = m.user_id
      where u.email = ${email}`;
    if (!membership) throw new Error("[e2e] user has no organisation");
    const orgId = membership.org_id as string;
    const today = new Date().toISOString().slice(0, 10);
    const [expense] = await sql`
      insert into expense
        (org_id, expense_number, supplier_invoice_number, expense_date,
         subtotal, tax_amount, total, contact_name, source)
      values (${orgId}, ${expenseNumber}, ${`E2E-CN-${tag}`}, ${today}, '-806.45',
        '-193.55', '-1000.00', 'E2E credit supplier', 'mydata')
      returning id`;
    await sql`
      insert into expense_item
        (expense_id, name, quantity, unit_price, tax_rate, tax_amount,
         line_total)
      values (${expense.id}, 'E2E credit supplier', '1', '-806.45', '24.00',
        '-193.55', '-1000.00')`;
    await sql`
      insert into inbound_document
        (org_id, country_code, kind, source, direction, external_ref,
         document_number, counterparty_name, amount, currency, issue_date,
         status, matched_expense_id)
      values (${orgId}, 'GR', 'credit_note', 'mydata_received', 'purchase',
        ${`E2E-CN-MARK-${tag}`}, ${`E2E-CN-${tag}`}, 'E2E credit supplier', '1000.00', 'EUR',
        ${today}, 2, ${expense.id})`;
    const [contact] = await sql`
      insert into contact (org_id, display_name)
      values (${orgId}, 'E2E credited client') returning id`;
    const [note] = await sql`
      insert into credit_note
        (org_id, contact_id, credit_note_number, status, issue_date, subtotal,
         tax_amount, total, contact_name, reason, origin)
      values (${orgId}, ${contact.id}, ${creditNoteNumber}, 3, ${today}, '806.45',
        '193.55', '1000.00', 'E2E credited client', 'other', 'external')
      returning id`;
    await sql`
      insert into credit_note_item
        (credit_note_id, name, quantity, unit_price, tax_rate, tax_amount,
         line_total)
      values (${note.id}, 'E2E credited client', '1', '806.45', '24.00',
        '193.55', '1000.00')`;
    return { expenseId: expense.id as string, creditNoteNumber };
  } finally {
    await sql.end();
  }
}
