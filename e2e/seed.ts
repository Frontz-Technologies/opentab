import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Direct database rows for e2e checks the UI cannot set up (a package whose
// end date has passed, another organisation's package). Same loader as
// global-setup.ts: `postgres` belongs to packages/db, and Playwright compiles
// this file to CJS, so `__dirname` works and `import.meta` must not be used.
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

let connection: Sql | undefined;

function getSql(): Sql {
  if (connection) return connection;
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e seed] no database URL set");
  const name = new URL(url).pathname.slice(1);
  if (name !== E2E_DATABASE) {
    throw new Error(`[e2e seed] refusing to write to database "${name}"`);
  }
  connection = loadPostgres()(url, { max: 1, onnotice: () => {} }) as Sql;
  return connection;
}

/** Closes the connection. Call it in `afterAll`. */
export async function closeSeed(): Promise<void> {
  await connection?.end();
  connection = undefined;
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
