import { createRequire } from "node:module";
import path from "node:path";
import { TEST_USER } from "./helpers";

/**
 * Test data for specs that need rows the UI cannot create (documents found
 * in a tax-authority source, open flags). Plain SQL against the database the
 * app under test uses. It lives under `e2e/`, is never imported by the app
 * and ships in no bundle.
 *
 * Guard: it refuses to run unless the database host is local and the run is
 * either a local Playwright run (`E2E_DATABASE_URL`) or CI (`CI` is set and
 * `DATABASE_URL` is the workflow's service database).
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function resolveSeedDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const url = env.E2E_DATABASE_URL || (env.CI ? env.DATABASE_URL : undefined);
  if (!url) {
    throw new Error(
      "[e2e seed] no database: set E2E_DATABASE_URL (local) or run in CI",
    );
  }
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(`[e2e seed] refusing non-local database host "${host}"`);
  }
  return url;
}

function loadPostgres() {
  const mod = createRequire(
    path.join(process.cwd(), "packages/db/package.json"),
  )("postgres");
  return mod.default ?? mod;
}

/** Day range every seeded row falls in, far from other specs' data. */
export const SEED_PERIOD = { from: "2031-05-01", to: "2031-05-31" };

const tag = TEST_USER.email.split("@")[0].replace(/^e2e-/, "");

/** Document numbers of the seeded rows, unique per run. */
export const SEEDED = {
  linked: `LNK-${tag}`,
  mismatch: `MIS-${tag}`,
  duplicate: `DUP-${tag}`,
  duplicateSource: `DUPSRC-${tag}`,
  noVat: `NOV-${tag}`,
  /** Written like the CSV importer does: amounts on the header, no line items. */
  imported: `IMP-${tag}`,
  cancelled: `CAN-${tag}`,
  cancelledSource: `CANSRC-${tag}`,
  receivedRecord: `REC-${tag}`,
  creditNote: `CRN-${tag}`,
  issuedRecord: `ISS-${tag}`,
  exoticRecord: `EXO-${tag}`,
  /** The longest number and name the columns hold, no spaces: must not stretch the page. */
  longRecord: `LONG-${tag}-`.padEnd(100, "x"),
};

/**
 * Inserts the documents-page rows for the e2e user's organisation. Call it
 * after the user is registered. Reruns never collide: every number carries
 * the run tag, and earlier seeded rows are removed first.
 */
export async function seedDocuments(): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(resolveSeedDatabaseUrl(), {
    max: 1,
    onnotice: () => {},
  });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${TEST_USER.email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;

    // A rerun (a retry, or the second viewport project) shares this
    // organisation: clear what an earlier seed and its specs left in the period.
    await sql`
      DELETE FROM inbound_document WHERE org_id = ${orgId}
        AND issue_date BETWEEN ${SEED_PERIOD.from} AND ${SEED_PERIOD.to}`;
    await sql`
      DELETE FROM expense WHERE org_id = ${orgId}
        AND expense_date BETWEEN ${SEED_PERIOD.from} AND ${SEED_PERIOD.to}`;

    const expense = async (
      n: string,
      supplierNumber: string,
      total: string,
      taxRate: string,
      source = "manual",
    ): Promise<string> => {
      const [row] = await sql`
        INSERT INTO expense (org_id, expense_number, supplier_invoice_number,
          expense_date, total, subtotal, tax_amount, uses_inclusive_tax,
          contact_name, source)
        VALUES (${orgId}, ${`E2E-${tag}-${n}`}, ${supplierNumber}, '2031-05-10',
          ${total}, ${total}, '0.00', true, ${`Supplier ${supplierNumber}`},
          ${source})
        RETURNING id`;
      await sql`
        INSERT INTO expense_item (expense_id, name, quantity, unit_price,
          tax_rate, tax_amount, line_total)
        VALUES (${row.id}, 'Item', '1', ${total}, ${taxRate}, '0.00', ${total})`;
      return row.id;
    };

    const source = async (
      number: string,
      fields: {
        amount: string;
        source?: string;
        kind?: string;
        currency?: string;
        status?: number;
        expenseId?: string;
        counterparty?: string;
      },
    ): Promise<string> => {
      const [row] = await sql`
        INSERT INTO inbound_document (org_id, country_code, kind, source,
          external_ref, document_number, counterparty_name, amount, currency,
          issue_date, status, matched_expense_id)
        VALUES (${orgId}, 'GR', ${fields.kind ?? "invoice"},
          ${fields.source ?? "mydata_received"}, ${`SEED-${number}`}, ${number},
          ${fields.counterparty ?? `Supplier ${number}`}, ${fields.amount}, ${fields.currency ?? "EUR"},
          '2031-05-10', ${fields.status ?? 1}, ${fields.expenseId ?? null})
        RETURNING id`;
      return row.id;
    };

    const flag = (
      kind: string,
      expenseId: string,
      docId: string,
      detail: object,
    ) => sql`
      INSERT INTO document_flag (org_id, kind, expense_id, inbound_document_id,
        detail_json)
      VALUES (${orgId}, ${kind}, ${expenseId}, ${docId}, ${sql.json(detail)})`;

    const linked = await expense(
      "1",
      SEEDED.linked,
      "124.00",
      "24.00",
      "mydata",
    );
    await source(SEEDED.linked, {
      amount: "124.00",
      status: 2,
      expenseId: linked,
    });

    const mismatch = await expense("2", SEEDED.mismatch, "100.00", "24.00");
    const mismatchDoc = await source(`${SEEDED.mismatch}-SRC`, {
      amount: "130.00",
    });
    await flag("amount_mismatch", mismatch, mismatchDoc, {
      documentAmount: "130.00",
      canonicalAmount: "100.00",
    });

    const duplicate = await expense("3", SEEDED.duplicate, "55.00", "24.00");
    const duplicateDoc = await source(SEEDED.duplicateSource, {
      amount: "55.00",
    });
    await flag("possible_duplicate", duplicate, duplicateDoc, {
      documentAmount: "55.00",
      canonicalAmount: "55.00",
    });

    const cancelled = await expense("5", SEEDED.cancelled, "40.00", "24.00");
    const cancelledDoc = await source(SEEDED.cancelledSource, {
      amount: "40.00",
    });
    await flag("cancelled_in_source", cancelled, cancelledDoc, {});

    await expense("4", SEEDED.noVat, "50.00", "0.00");

    await sql`
      INSERT INTO expense (org_id, expense_number, supplier_invoice_number,
        expense_date, total, subtotal, tax_amount, contact_name, source)
      VALUES (${orgId}, ${`E2E-${tag}-6`}, ${SEEDED.imported}, '2031-05-10',
        '100.00', '80.65', '19.35', ${`Supplier ${SEEDED.imported}`}, 'import')`;

    await source(SEEDED.receivedRecord, { amount: "77.00" });
    await source(SEEDED.creditNote, { amount: "20.00", kind: "credit_note" });
    await source(SEEDED.issuedRecord, {
      amount: "88.00",
      source: "mydata_transmitted",
    });
    await source(SEEDED.exoticRecord, { amount: "9.00", currency: "XYZ" });
    await source(SEEDED.longRecord, {
      amount: "6.00",
      counterparty: "y".repeat(255),
    });
  } finally {
    await sql.end();
  }
}

/** Day range of the unread mail files: a month no other seeded row uses. */
export const UNREAD_PERIOD = { from: "2031-06-01", to: "2031-06-30" };

/** File names of the seeded mail files nobody has read, unique per run. */
export const UNREAD_FILES = {
  failed: `scan-${tag}-failed.pdf`,
  reading: `scan-${tag}-reading.pdf`,
  waitingAi: `scan-${tag}-ai.pdf`,
};

/**
 * Three stored mail files with no amount: one that could not be read, one
 * still being read and one waiting for AI. They carry no document date, only
 * the mail date, so the page must place them by that day.
 */
export async function seedUnreadMail(): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(resolveSeedDatabaseUrl(), {
    max: 1,
    onnotice: () => {},
  });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${TEST_USER.email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;

    await sql`
      DELETE FROM inbound_document WHERE org_id = ${orgId}
        AND external_ref LIKE ${`SEED-MAIL-${tag}-%`}`;
    await sql`
      DELETE FROM expense WHERE org_id = ${orgId}
        AND expense_date BETWEEN ${UNREAD_PERIOD.from} AND ${UNREAD_PERIOD.to}`;

    for (const [key, state] of [
      ["failed", "failed"],
      ["reading", "pending"],
      ["waitingAi", "no_ai"],
    ] as const) {
      await sql`
        INSERT INTO inbound_document (org_id, country_code, kind, source,
          external_ref, file_name, mime_type, status, fetched_at, raw_payload_json)
        VALUES (${orgId}, 'GR', 'invoice', 'mailbox',
          ${`SEED-MAIL-${tag}-${key}`}, ${UNREAD_FILES[key]}, 'application/pdf',
          1, now(), ${sql.json({ read: { state }, mail: { date: "2031-06-12" } })})`;
    }
  } finally {
    await sql.end();
  }
}

/**
 * Changes the role of the e2e user in its organisation, so a spec can see a
 * page as an accountant. Put the role back when the spec is done.
 */
export async function setTestUserRole(
  role: "owner" | "accountant",
): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(resolveSeedDatabaseUrl(), {
    max: 1,
    onnotice: () => {},
  });
  try {
    await sql`
      UPDATE org_membership SET role = ${role}
      WHERE user_id = (SELECT id FROM "user" WHERE email = ${TEST_USER.email})`;
  } finally {
    await sql.end();
  }
}
