import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { organisations, orgMemberships, users } from "@opentab/db/schema";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.db;
  },
}));

import { createCompany } from "@/lib/company";
import { createCompanySchema } from "@/lib/entities";

const USER = "company-owner";
let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  holder.db = db;
  await db
    .insert(users)
    .values({ id: USER, email: "owner@example.test", name: "Owner" });
});
afterAll(() => teardown());

const input = {
  userId: USER,
  name: "Acme",
  country: "JP",
  currency: "USD",
  timeZone: "UTC",
} as const;

describe("createCompanySchema", () => {
  it("takes Kosovo, which names suppliers too", () => {
    const xk = {
      name: "Acme",
      country: "XK",
      currency: "EUR",
      timeZone: "UTC",
    };
    expect(createCompanySchema.safeParse(xk).success).toBe(true);
  });
});

describe("createCompany", () => {
  it("makes one organisation and its owner", async () => {
    const orgId = await createCompany(input);
    const [org] = await db
      .select()
      .from(organisations)
      .where(eq(organisations.id, orgId));
    expect(org).toMatchObject({
      name: "Acme",
      countryCode: "JP",
      defaultCurrency: "USD",
      isDemo: false,
    });
    const members = await db
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.orgId, orgId));
    expect(members).toMatchObject([{ userId: USER, role: "owner" }]);
  });

  it("leaves nothing when the membership cannot be made", async () => {
    await db.execute(
      sql`alter table org_membership add check (false) not valid`,
    );
    await expect(createCompany({ ...input, name: "Half" })).rejects.toThrow();
    expect(
      await db
        .select()
        .from(organisations)
        .where(eq(organisations.name, "Half")),
    ).toHaveLength(0);
  });
});
