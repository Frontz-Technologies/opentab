import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { organisations, orgMemberships, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { getToolContextForUser } from "@/lib/tool-catalogue";
import {
  setupToolDb,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";

describe("getToolContextForUser time zone", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  const ctx = (userId: string) =>
    getToolContextForUser(userId, db as unknown as Db);

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    await db
      .update(organisations)
      .set({ countryCode: "GR" })
      .where(eq(organisations.id, ORG_A));
    await db.insert(users).values([
      { id: "u-default", email: "d@example.test", name: "D" },
      {
        id: "u-saved",
        email: "s@example.test",
        name: "S",
        timezone: "Pacific/Auckland",
      },
      { id: "u-intl", email: "i@example.test", name: "I" },
    ]);
    await db.insert(orgMemberships).values([
      { userId: "u-default", orgId: ORG_A, role: "owner" },
      { userId: "u-saved", orgId: ORG_A, role: "accountant" },
      { userId: "u-intl", orgId: ORG_B, role: "owner" },
    ]);
  }, 60_000);
  afterAll(() => teardown());

  it("uses the country's zone while the saved zone is the UTC default", async () => {
    expect((await ctx("u-default"))?.org.timeZone).toBe("Europe/Athens");
  });

  it("keeps a zone the user saved", async () => {
    expect((await ctx("u-saved"))?.org.timeZone).toBe("Pacific/Auckland");
  });

  it("stays on UTC when the country has no default zone", async () => {
    expect((await ctx("u-intl"))?.org.timeZone).toBe("UTC");
  });
});
