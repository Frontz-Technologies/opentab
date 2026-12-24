import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { createTestDbAt, type TestDatabase } from "@opentab/db/test-utils";
import { seedOrg, type SeededOrg } from "../helpers/tenant-fixture";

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

async function itemFor(org: SeededOrg) {
  const { rows } = await db.execute(
    sql`select id from invoice where org_id = ${org.orgId}`,
  );
  await db.execute(
    sql`insert into invoice_item (invoice_id, name) values (${rows[0]!.id as string}, ${`Item ${org.label}`})`,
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
    a = await seedOrg(db, "a");
    b = await seedOrg(db, "b");
    await itemFor(a);
    await itemFor(b);
    await db.execute(sql`
      insert into account (id, account_id, provider_id, user_id, password, created_at, updated_at)
      values ('acc-a', ${a.userId}, 'credential', ${a.userId}, ${await hashPassword(PASSWORD)}, now(), now())
    `);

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

  it("shows each organisation only its own rows, line tables included", async () => {
    const own = await asApp(a.orgId, async (tx) => {
      const contacts = await tx.execute(sql`select org_id from contact`);
      const items = await tx.execute(sql`select name from invoice_item`);
      return { contacts: contacts.rows, items: items.rows };
    });
    expect(own.contacts).toEqual([{ org_id: a.orgId }]);
    expect(own.items).toEqual([{ name: "Item a" }]);
  });
});
