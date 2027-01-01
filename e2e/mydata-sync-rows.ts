import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { encryptField } from "../apps/web/lib/security/crypto";
import { seedBills } from "./bills";

// Seeds for the myDATA sync status spec. Nothing here reaches AADE: the login is
// made up, and no job worker runs beside the e2e server.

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
 * Makes the user's organisation Greek, gives it a made-up login encrypted with
 * the server's key, and writes the sync state of the received direction.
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
    await sql`delete from inbox_item where org_id = ${orgId}`;
    if (seed.credential === false) return;
    await sql`
      insert into country_integration_credential
        (org_id, country_code, kind, is_active, config_json)
      values (${orgId}, 'GR', 'mydata', ${!seed.inactive}, ${sql.json({
        aadeUserId: "e2e-user",
        subscriptionKey: encryptField("e2e-made-up-key"),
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
        insert into inbox_item
          (org_id, kind, source, direction, external_ref, status,
           raw_payload_json, issue_date)
        values (${orgId}, 'bill', 'mydata_received', 'purchase', ${`e2e-sync-${i}`}, 1, '{}'::jsonb,
          '2026-02-01')`;
    }
  } finally {
    await sql.end();
  }
}

/**
 * Adds what a sync of a received credit note leaves: a supplier credit linked
 * to its source record. Nothing here submits anything.
 */
export async function seedSyncedCreditNotes(
  email: string,
): Promise<{ expenseId: string }> {
  // Fresh numbers per call: a project or a retry seeds the same organisation again.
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
    const today = new Date().toISOString().slice(0, 10);
    const [creditId] = seedBills({ orgId }, [
      {
        supplier: "E2E credit supplier",
        number: `E2E-CN-${tag}`,
        date: today,
        net: "-806.45",
        vat: "-193.55",
        origin: "integration",
      },
    ]);
    await sql`
      insert into inbox_item
        (org_id, kind, source, direction, external_ref,
         document_number, counterparty_name, amount, currency, issue_date,
         status, document_id)
      values (${orgId}, 'supplier_credit', 'mydata_received', 'purchase',
        ${`E2E-CN-MARK-${tag}`}, ${`E2E-CN-${tag}`}, 'E2E credit supplier', '1000.00', 'EUR',
        ${today}, 2, ${creditId})`;
    return { expenseId: creditId };
  } finally {
    await sql.end();
  }
}
