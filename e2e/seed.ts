import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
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

/** A `ready` package of this month whose end date passed two days ago. It has no file. */
export async function seedExpiredPackage(
  orgId: string,
  userId: string,
): Promise<string> {
  const sql = getSql();
  const [row] = await sql`
    INSERT INTO accountant_package
      (org_id, period, status, file_size, entry_count, missing_count, created_by, expires_at)
    VALUES
      (${orgId}, ${currentPeriod()}, 'ready', 1234, 3, 0, ${userId},
       (now() AT TIME ZONE 'UTC') - interval '2 days')
    RETURNING id`;
  return row.id;
}

/** A new organisation with one `ready` package, created by the given user. */
export async function seedOtherOrgPackage(
  userId: string,
): Promise<{ orgId: string; packageId: string }> {
  const sql = getSql();
  const slug = `e2e-other-${randomUUID().slice(0, 8)}`;
  const [org] = await sql`
    INSERT INTO organisation (name, slug, country_code)
    VALUES (${slug}, ${slug}, 'GR') RETURNING id`;
  const [pkg] = await sql`
    INSERT INTO accountant_package
      (org_id, period, status, file_size, entry_count, missing_count, created_by, expires_at)
    VALUES
      (${org.id}, ${currentPeriod()}, 'ready', 1234, 3, 0, ${userId},
       (now() AT TIME ZONE 'UTC') + interval '10 days')
    RETURNING id`;
  return { orgId: org.id, packageId: pkg.id };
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
    await sql`DELETE FROM accountant_package WHERE id = ${id}`;
  }
  for (const id of ids.expenses ?? []) {
    await sql`DELETE FROM expense WHERE id = ${id}`;
  }
  for (const id of ids.orgs ?? []) {
    await sql`DELETE FROM organisation WHERE id = ${id}`;
  }
}
