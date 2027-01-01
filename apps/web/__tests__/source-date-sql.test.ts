import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { inboxItems, organisations } from "@opentab/db/schema";
import { sourceDateSql } from "@/lib/inbox/source-date";

let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(() => teardown());

describe("sourceDateSql", () => {
  it("counts the fetch day in the company's zone, whatever the session's", async () => {
    const [org] = await db
      .insert(organisations)
      .values(testOrg({ name: "Org", slug: "org" }))
      .returning();
    await db.insert(inboxItems).values({
      orgId: org.id,
      kind: "bill",
      direction: "purchase",
      source: "mailbox",
      fetchedAt: new Date("2026-01-15T22:30:00Z"),
    });
    await db.execute(sql.raw("SET TIME ZONE 'America/Los_Angeles'"));
    const [row] = await db
      .select({ day: sourceDateSql("Europe/Athens") })
      .from(inboxItems);
    expect(row.day).toBe("2026-01-16");
  });
});
