import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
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
 * `DATABASE_URL` is the workflow's service database). It also refuses any
 * database not named `opentab_e2e`.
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
  const name = new URL(url).pathname.slice(1);
  if (name !== E2E_DATABASE) {
    throw new Error(`[e2e seed] refusing to write to database "${name}"`);
  }
  return url;
}

// `postgres` belongs to packages/db, and Playwright compiles this file to CJS,
// so `__dirname` works and `import.meta` must not be used.
function loadPostgres() {
  const root = path.resolve(__dirname, "..");
  const mod = createRequire(path.join(root, "packages/db/package.json"))(
    "postgres",
  );
  return mod.default ?? mod;
}

/** The only database name these helpers will write to. */
const E2E_DATABASE = "opentab_e2e";

type Sql = ReturnType<ReturnType<typeof loadPostgres>>;

function connect(): Sql {
  return loadPostgres()(resolveSeedDatabaseUrl(), {
    max: 1,
    onnotice: () => {},
  }) as Sql;
}

let connection: Sql | undefined;

function getSql(): Sql {
  connection ??= connect();
  return connection;
}

/** Closes the shared connection of the helpers below. Call it in `afterAll`. */
export async function closeSeed(): Promise<void> {
  await connection?.end();
  connection = undefined;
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
  const sql = connect();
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

const currentPeriod = () => new Date().toISOString().slice(0, 7);

/** The user and organisation behind a registered e2e account. */
export async function getTestOrg(
  email: string,
): Promise<{ userId: string; orgId: string }> {
  const sql = getSql();
  const rows = await sql`
    SELECT u.id AS user_id, m.org_id
    FROM "user" u JOIN org_membership m ON m.user_id = u.id
    WHERE u.email = ${email}`;
  if (rows.length !== 1) throw new Error(`[e2e seed] no org for ${email}`);
  return { userId: rows[0].user_id, orgId: rows[0].org_id };
}

/**
 * Where the app under test reads stored files: UPLOADS_DIR, else `uploads`
 * in the web app's working directory (CI and the local Playwright server both
 * start it from `apps/web`).
 */
function uploadsDir(): string {
  return path.resolve(
    process.env.UPLOADS_DIR || path.join(__dirname, "../apps/web/uploads"),
  );
}

// An empty ZIP: the 22-byte end-of-central-directory record.
const EMPTY_ZIP = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x05, 0x06]),
  Buffer.alloc(18),
]);

/**
 * A `ready` package of this month with a real ZIP on disk, so the download
 * route answers 200 until a guard (org, end date) refuses it.
 */
export async function seedPackage(
  orgId: string,
  userId: string,
): Promise<string> {
  const sql = getSql();
  const id = randomUUID();
  const key = `${orgId}/packages/${id}.zip`;
  const file = path.join(uploadsDir(), key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, EMPTY_ZIP);
  await sql`
    INSERT INTO accountant_package
      (id, org_id, period, status, file_path, file_size, entry_count, missing_count, created_by, expires_at)
    VALUES
      (${id}, ${orgId}, ${currentPeriod()}, 'ready', ${key}, ${EMPTY_ZIP.length}, 3, 0, ${userId},
       (now() AT TIME ZONE 'UTC') + interval '10 days')`;
  return id;
}

/** Moves a package to another organisation. Its file stays where it is. */
export async function movePackageToOrg(
  packageId: string,
  orgId: string,
): Promise<void> {
  const sql = getSql();
  await sql`UPDATE accountant_package SET org_id = ${orgId} WHERE id = ${packageId}`;
}

/** Sets a package's end date to two days ago. */
export async function expirePackage(packageId: string): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE accountant_package
    SET expires_at = (now() AT TIME ZONE 'UTC') - interval '2 days'
    WHERE id = ${packageId}`;
}

/** A new, empty organisation. */
export async function seedOtherOrg(): Promise<string> {
  const sql = getSql();
  const slug = `e2e-other-${randomUUID().slice(0, 8)}`;
  const [org] = await sql`
    INSERT INTO organisation (name, slug, country_code)
    VALUES (${slug}, ${slug}, 'GR') RETURNING id`;
  return org.id;
}

/** A myDATA expense of this month with no attachment. Returns its id and supplier name. */
export async function seedMydataExpenseWithoutPdf(
  orgId: string,
): Promise<{ id: string; supplier: string }> {
  const sql = getSql();
  const supplier = `E2E Supplier ${randomUUID().slice(0, 8)}`;
  const [row] = await sql`
    INSERT INTO expense
      (org_id, expense_number, expense_date, contact_name, source)
    VALUES
      (${orgId}, ${`E2E-${randomUUID().slice(0, 8)}`}, ${`${currentPeriod()}-01`},
       ${supplier}, 'mydata')
    RETURNING id`;
  return { id: row.id, supplier };
}

/** Removes rows made by the helpers above. Deleting an organisation removes its rows. */
export async function removeSeeded(ids: {
  packages?: string[];
  expenses?: string[];
  orgs?: string[];
}): Promise<void> {
  const sql = getSql();
  for (const id of ids.packages ?? []) {
    const rows = await sql`
      DELETE FROM accountant_package WHERE id = ${id} RETURNING file_path`;
    if (rows[0]?.file_path) {
      await rm(path.join(uploadsDir(), rows[0].file_path), { force: true });
    }
  }
  for (const id of ids.expenses ?? []) {
    await sql`DELETE FROM expense WHERE id = ${id}`;
  }
  for (const id of ids.orgs ?? []) {
    await sql`DELETE FROM organisation WHERE id = ${id}`;
  }
}
