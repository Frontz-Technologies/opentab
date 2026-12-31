import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { sql } from "drizzle-orm";
import {
  asRole,
  createTestDb,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  contacts,
  organisations,
  orgMemberships,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg, inUser, NestedTenantScopeError } from "@/lib/tenancy";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "user-a";
const USER_B = "user-b";

let db: Db;
let raw: TestDatabase;
let teardown: () => Promise<void>;

async function setting(): Promise<string | null> {
  const res = await raw.execute(
    sql`select current_setting('app.user_id', true) as v`,
  );
  return (res.rows as { v: string | null }[])[0]?.v ?? null;
}

beforeAll(async () => {
  const test = await createTestDb();
  raw = test.db;
  db = test.db as unknown as Db;
  teardown = test.teardown;
  await db.insert(users).values([
    { id: USER_A, email: "a@example.test", name: "a" },
    { id: USER_B, email: "b@example.test", name: "b" },
  ]);
  await db
    .insert(organisations)
    .values([
      testOrg({ id: ORG_A, name: "a", slug: "a", defaultCurrency: "EUR" }),
      testOrg({ id: ORG_B, name: "b", slug: "b", defaultCurrency: "EUR" }),
    ]);
  await db.insert(orgMemberships).values([
    { userId: USER_A, orgId: ORG_A, role: "owner" },
    { userId: USER_B, orgId: ORG_B, role: "owner" },
  ]);
  await db.insert(contacts).values([
    { orgId: ORG_A, displayName: "A contact" },
    { orgId: ORG_B, displayName: "B contact" },
  ]);
});
afterAll(() => teardown());
beforeEach(() => asRole(raw, "opentab_app"));
afterEach(() => resetRole(raw));

describe("inUser", () => {
  it("shows only the user's own membership row", async () => {
    const rows = await inUser(
      USER_A,
      (tx) => tx.select().from(orgMemberships),
      { base: db },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: USER_A, orgId: ORG_A });
  });

  it("shows only the organisation the user belongs to", async () => {
    const rows = await inUser(USER_A, (tx) => tx.select().from(organisations), {
      base: db,
    });
    expect(rows.map((r) => r.id)).toEqual([ORG_A]);
  });

  it("gets an error from an organisation-scoped table", async () => {
    await expect(
      inUser(USER_A, (tx) => tx.select().from(contacts), { base: db }),
    ).rejects.toThrow();
  });

  it("cannot join another organisation", async () => {
    await expect(
      inUser(
        USER_A,
        (tx) =>
          tx
            .insert(orgMemberships)
            .values({ userId: USER_A, orgId: ORG_B, role: "owner" }),
        { base: db },
      ),
    ).rejects.toThrow();
  });

  it("ends the setting with the transaction", async () => {
    await inUser(USER_A, async () => undefined, { base: db });
    expect(await setting()).toBeOneOf(["", null]);
  });

  it("refuses an organisation scope inside it, and the reverse", async () => {
    await expect(
      inUser(
        USER_A,
        () => inOrg({ orgId: ORG_A }, async () => undefined, { base: db }),
        { base: db },
      ),
    ).rejects.toThrow(NestedTenantScopeError);
    await expect(
      inOrg(
        { orgId: ORG_A },
        () => inUser(USER_A, async () => undefined, { base: db }),
        { base: db },
      ),
    ).rejects.toThrow(NestedTenantScopeError);
  });

  it("refuses a write when read-only", async () => {
    await expect(
      inUser(USER_A, (tx) => tx.update(organisations).set({ name: "x" }), {
        base: db,
        readOnly: true,
      }),
    ).rejects.toThrow();
  });
});
