import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { createTestDbAt, type TestDatabase } from "@opentab/db/test-utils";
import { randomUUID } from "node:crypto";
import { seedBill } from "../helpers/purchase-view";

const { holder } = vi.hoisted(() => ({ holder: { db: null as unknown } }));

vi.mock("@/lib/db", () => ({
  get db() {
    return holder.db;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.db;
  },
}));
vi.mock("../../lib/email/transport", () => ({ sendEmail: vi.fn() }));

const PASSWORD = "upgrade-password-123";

let upgrade: () => Promise<void>;
let teardown: () => Promise<void>;
let db: TestDatabase;
let a: SeededOrg;
let b: SeededOrg;

interface SeededOrg {
  orgId: string;
  userId: string;
  label: string;
}

// Only tables that exist at main's state: the shared fixture also fills tables
// that later migrations add.
async function seedOrg(label: string): Promise<SeededOrg> {
  const orgId = randomUUID();
  const userId = `u-${label}`;
  await db.execute(
    sql`insert into "user" (id, email, name) values (${userId}, ${`user-${label}@example.test`}, ${`User ${label}`})`,
  );
  await db.execute(
    sql`insert into organisation (id, name, slug, country_code, default_currency) values (${orgId}, ${`Org ${label}`}, ${`org-${label}`}, 'CH', 'EUR')`,
  );
  await db.execute(
    sql`insert into org_membership (user_id, org_id) values (${userId}, ${orgId})`,
  );
  await db.execute(
    sql`insert into contact (org_id, display_name) values (${orgId}, ${`Contact ${label}`})`,
  );
  return { orgId, userId, label };
}

// One row in every place the upgrade drops, so the DROPs run on data.
async function seedOldExpense({ orgId }: SeededOrg) {
  const expenseId = randomUUID();
  const inboundId = randomUUID();
  await db.execute(
    sql`insert into expense (id, org_id, expense_number, expense_date) values (${expenseId}, ${orgId}, 'EXP-0001', '2026-03-10')`,
  );
  await db.execute(
    sql`insert into expense_item (expense_id, name) values (${expenseId}, 'Fuel')`,
  );
  await db.execute(
    sql`insert into expense_attachment (expense_id, file_path, file_name, mime_type, file_size, file_hash) values (${expenseId}, 'a.pdf', 'a.pdf', 'application/pdf', 1, ${"0".repeat(64)})`,
  );
  await db.execute(
    sql`insert into inbound_document (id, org_id, country_code, kind, direction, matched_expense_id) values (${inboundId}, ${orgId}, 'GR', 'invoice', 'purchase', ${expenseId})`,
  );
  await db.execute(
    sql`insert into document_flag (org_id, kind, expense_id, related_expense_id, inbound_document_id) values (${orgId}, 'suggested_match', ${expenseId}, ${expenseId}, ${inboundId})`,
  );
}

function asApp<T>(orgId: string, fn: (tx: TestDatabase) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    await tx.execute(sql`set local role opentab_app`);
    return fn(tx as unknown as TestDatabase);
  });
}

describe("a database at main's state, with data, upgraded to this branch", () => {
  beforeAll(async () => {
    const at = await createTestDbAt("_user_is_demo");
    db = at.db;
    upgrade = at.upgrade;
    teardown = at.teardown;
    a = await seedOrg("a");
    b = await seedOrg("b");
    await db.execute(sql`
      insert into account (id, account_id, provider_id, user_id, password, created_at, updated_at)
      values ('acc-a', ${a.userId}, 'credential', ${a.userId}, ${await hashPassword(PASSWORD)}, now(), now())
    `);
    await seedOldExpense(a);

    await upgrade();
    holder.db = db;
  }, 120_000);

  afterAll(async () => {
    await teardown();
  });

  it("has users.is_demo, false for everyone with data", async () => {
    const { rows } = await db.execute(
      sql`select id, is_demo from "user" order by id`,
    );
    expect(rows).toEqual([
      { id: a.userId, is_demo: false },
      { id: b.userId, is_demo: false },
    ]);
  });

  it("has the seeded Greek VAT rates and the new document tables", async () => {
    const rates = await db.execute(
      sql`select count(*)::int as n from tax_rate where country_code = 'GR' and tax_type = 'vat'`,
    );
    expect(rates.rows[0]!.n).toBe(4);
    const docs = await db.execute(sql`select count(*)::int as n from document`);
    expect(docs.rows[0]!.n).toBe(0);
  });

  it("drops the old expense tables and columns, rows and all", async () => {
    const tables = await db.execute(sql`
      select table_name from information_schema.tables
      where table_name in ('expense', 'expense_item', 'expense_attachment')
    `);
    expect(tables.rows).toEqual([]);
    const columns = await db.execute(sql`
      select column_name from information_schema.columns
      where column_name in ('expense_id', 'related_expense_id', 'matched_expense_id')
    `);
    expect(columns.rows).toEqual([]);
    const kept = await db.execute(sql`
      select (select count(*) from inbound_document)::int as records,
             (select count(*) from document_flag)::int as flags
    `);
    expect(kept.rows).toEqual([{ records: 1, flags: 1 }]);
  });

  it("lets an existing user sign in", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("EMAIL_SMTP_HOST", "smtp.example.com");
    try {
      const { auth } = await import("@/lib/auth-server");
      const res = await auth.api.signInEmail({
        body: { email: "user-a@example.test", password: PASSWORD },
        asResponse: true,
      });
      expect(res.status).toBe(200);
      expect(res.headers.getSetCookie().length).toBeGreaterThan(0);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it("raises when a query runs with no organisation set", async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role opentab_app`);
        await tx.execute(sql`select count(*) from contact`);
      }),
    ).rejects.toThrow();
  });

  it("shows each organisation only its own rows", async () => {
    const own = await asApp(a.orgId, async (tx) => {
      const contacts = await tx.execute(sql`select org_id from contact`);
      return contacts.rows;
    });
    expect(own).toEqual([{ org_id: a.orgId }]);
  });

  it("shows each organisation only its own document lines", async () => {
    await seedBill(db as never, a.orgId);
    await seedBill(db as never, b.orgId);

    const own = await asApp(a.orgId, async (tx) => {
      const lines = await tx.execute(sql`select org_id from document_line`);
      return lines.rows;
    });
    expect(own).toEqual([{ org_id: a.orgId }]);
  });
});
