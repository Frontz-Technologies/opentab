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
  if (!url) throw new Error("[e2e] no database url for the proposal rows");
  return url;
}

/**
 * Stores an open proposal to change the e-mail of the user's contact, as the
 * assistant's gate would: the input as sent and the diff a dry run gives.
 * Returns the proposal id. No app can write yet, so a spec cannot ask for one.
 */
export async function seedEmailProposal(
  email: string,
  company: string,
  change: { before: string | null; after: string },
  /** Set for a suggestion of a connected app: its client id (an https address). */
  appClientId?: string,
): Promise<string> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [row] = await sql`
      SELECT u.id AS "userId", m.org_id AS "orgId", c.id AS "contactId"
      FROM "user" u
      JOIN org_membership m ON m.user_id = u.id
      JOIN contact c ON c.org_id = m.org_id AND c.company = ${company}
      WHERE u.email = ${email}`;
    if (!row) throw new Error("[e2e seed] test user or contact not found");
    const input = { id: row.contactId, email: change.after };
    const diff = { email: { before: change.before, after: change.after } };
    const [made] = await sql`
      INSERT INTO proposal (org_id, user_id, channel, actor_kind, mcp_client_id,
        capability, record_id, input, diff, expires_at)
      VALUES (${row.orgId}, ${row.userId},
        ${appClientId ? "mcp" : "agent"}, ${appClientId ? "mcp_client" : "agent"},
        ${appClientId ?? null}, 'update_contact',
        ${row.contactId}, ${sql.json(input)}, ${sql.json(diff)},
        now() + interval '7 days')
      RETURNING id`;
    return made.id;
  } finally {
    await sql.end();
  }
}

/** The e-mail stored for the user's contact, read from the database. */
export async function storedEmail(
  email: string,
  company: string,
): Promise<string | null> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [row] = await sql`
      SELECT c.email FROM contact c
      JOIN org_membership m ON m.org_id = c.org_id
      JOIN "user" u ON u.id = m.user_id
      WHERE u.email = ${email} AND c.company = ${company}`;
    return row ? row.email : null;
  } finally {
    await sql.end();
  }
}
