import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  asRole,
  createTestDb,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  oauthClient,
  oauthConsent,
  organisations,
  orgMemberships,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
const { holder } = vi.hoisted(() => ({
  holder: { db: null as unknown },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.db;
  },
}));

import { checkAccess } from "@/lib/mcp/access";
import { MCP_SCOPE } from "@/lib/mcp/auth-plugins";
import { loadMembershipRole } from "@/lib/mcp/role-lookup";
import { contextForMcp } from "@/lib/capabilities";

const ORG = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-01T10:00:00Z");
const claims = (sub: string) => ({
  sub,
  azp: "client-1",
  iat: NOW.getTime() / 1000 + 60,
});

let raw: TestDatabase;
let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  const test = await createTestDb();
  raw = test.db;
  db = test.db as unknown as Db;
  teardown = test.teardown;
  holder.db = test.db;
  await db
    .insert(organisations)
    .values([
      testOrg({ id: ORG, name: "a", slug: "a", defaultCurrency: "EUR" }),
      testOrg({ id: ORG_B, name: "b", slug: "b", defaultCurrency: "EUR" }),
    ]);
  for (const id of ["owner", "granted-none", "other"]) {
    await db.insert(users).values({ id, email: `${id}@x.test`, name: id });
  }
  await db.insert(orgMemberships).values([
    { userId: "owner", orgId: ORG, role: "owner" },
    { userId: "granted-none", orgId: ORG, role: "owner" },
    { userId: "other", orgId: ORG_B, role: "accountant" },
  ]);
  await db.insert(oauthClient).values({
    id: "c1",
    clientId: "client-1",
    redirectUris: ["http://localhost/cb"],
  });
  await db.insert(oauthConsent).values({
    id: "k1",
    clientId: "client-1",
    userId: "owner",
    scopes: [MCP_SCOPE],
    createdAt: NOW,
    updatedAt: NOW,
  });
});
afterAll(() => teardown());
beforeEach(() => asRole(raw, "opentab_app"));
afterEach(() => resetRole(raw));

describe("MCP token access as the app role", () => {
  it("grants a user with a consent and a membership", async () => {
    expect(await checkAccess(claims("owner"), db)).toMatchObject({
      ok: true,
      userId: "owner",
    });
  });

  it("refuses a user without a consent, and never reads another user's", async () => {
    expect(await checkAccess(claims("granted-none"), db)).toMatchObject({
      ok: false,
      status: 401,
      reason: "no consent",
    });
  });

  it("finds the role of the user's own membership only", async () => {
    expect(await loadMembershipRole("other")).toBe("accountant");
    expect(await loadMembershipRole("nobody")).toBeNull();
  });

  it("builds the tool context from the user's own organisation", async () => {
    const ctx = await contextForMcp("owner", "client-1", db);
    expect(ctx?.principal.orgId).toBe(ORG);
    expect(await contextForMcp("nobody", "client-1", db)).toBeNull();
  });
});
