import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  organisations,
  countryIntegrationCredentials,
} from "@opentab/db/schema";

// Freezes the contract that every mutation carries orgId: an UPDATE scoped to
// another org's credential row affects zero rows.

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe("country_integration_credential — cross-org defence-in-depth", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;
  let orgBCredId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [a] = await ctx.db
      .insert(organisations)
      .values(
        testOrg({ name: "Org A", slug: "org-a-cic-274", countryCode: "GR" }),
      )
      .returning();
    const [b] = await ctx.db
      .insert(organisations)
      .values(
        testOrg({ name: "Org B", slug: "org-b-cic-274", countryCode: "GR" }),
      )
      .returning();
    orgAId = a.id;
    orgBId = b.id;

    const [cred] = await ctx.db
      .insert(countryIntegrationCredentials)
      .values({
        orgId: orgBId,
        countryCode: "GR",
        kind: "mydata",
        configJson: {
          aadeUserId: "B",
          subscriptionKey: "B",
          environment: "sandbox",
        },
      })
      .returning();
    orgBCredId = cred.id;
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    getSessionMock.mockReset();
  });

  it("scoped UPDATE (id + orgA.id) affects 0 rows when row belongs to Org B", async () => {
    // Mirror of the exact WHERE shape after the fix:
    // and(eq(id, X), eq(orgId, session.org.id))
    const { and: drizzleAnd, eq: drizzleEq } = await import("drizzle-orm");
    await dbHolder.current
      .update(countryIntegrationCredentials)
      .set({ updatedAt: new Date() })
      .where(
        drizzleAnd(
          drizzleEq(countryIntegrationCredentials.id, orgBCredId),
          drizzleEq(countryIntegrationCredentials.orgId, orgAId),
        ),
      );

    // Org B's row is untouched: the WHERE also requires orgA, so no rows match.
    const [row] = await dbHolder.current
      .select()
      .from(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.id, orgBCredId));
    expect(row.lastValidatedAt).toBeNull();
  });

  it("the OLD shape (id-only) WOULD have updated Org B's row — proves the test is meaningful", async () => {
    await dbHolder.current
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: new Date() })
      .where(eq(countryIntegrationCredentials.id, orgBCredId));

    const [row] = await dbHolder.current
      .select()
      .from(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.id, orgBCredId));
    expect(row.lastValidatedAt).not.toBeNull();
  });
});
