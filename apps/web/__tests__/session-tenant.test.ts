import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { createTestDb, asRole, resetRole } from "@opentab/db/test-utils";
import { users, organisations, orgMemberships } from "@opentab/db/schema";
import { sql } from "drizzle-orm";

const { dbHolder, authUser } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  authUser: { current: { id: "", name: "", email: "" } },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth-server", () => ({
  auth: { api: { getSession: async () => ({ user: authUser.current }) } },
}));

import { getSession } from "@/lib/session";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

describe("getSession as the app role", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    dbHolder.current = db;
    await db.insert(organisations).values([
      { id: ORG_A, name: "Alpha", slug: "alpha", defaultCurrency: "EUR" },
      { id: ORG_B, name: "Beta", slug: "beta", defaultCurrency: "EUR" },
    ]);
    for (const id of ["u-a", "u-b", "u-none"]) {
      await db
        .insert(users)
        .values({ id, email: `${id}@example.test`, name: id });
    }
    await db.insert(orgMemberships).values([
      { userId: "u-a", orgId: ORG_A, role: "owner" },
      { userId: "u-b", orgId: ORG_B, role: "accountant" },
    ]);
  });
  afterAll(async () => teardown());
  beforeEach(() => asRole(db, "opentab_app"));
  afterEach(() => resetRole(db));

  const as = (id: string) => {
    authUser.current = { id, name: id, email: `${id}@example.test` };
    return getSession();
  };

  it("gives each user their own organisation and role", async () => {
    const a = await as("u-a");
    expect(a).toMatchObject({
      org: { id: ORG_A, name: "Alpha" },
      role: "owner",
    });
    const b = await as("u-b");
    expect(b).toMatchObject({
      org: { id: ORG_B, name: "Beta" },
      role: "accountant",
    });
  });

  it("returns null without a membership", async () => {
    expect(await as("u-none")).toBeNull();
  });

  it("leaves no user setting on the connection", async () => {
    await as("u-a");
    const res = await db.execute(
      sql`select current_setting('app.user_id', true) as v`,
    );
    const value = (res.rows as { v: string | null }[])[0]?.v;
    expect(value === null || value === "").toBe(true);
  });
});
