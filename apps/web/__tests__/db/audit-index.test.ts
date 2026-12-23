import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { seedOrg, type SeededOrg } from "../helpers/tenant-fixture";

// The audit list of an organisation reads the newest 50 rows. With enough rows the planner
// must walk audit_event_org_occurred_idx backwards and stop, with no sort of the whole org.

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: SeededOrg;
let b: SeededOrg;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  a = await seedOrg(db, "ai-a");
  b = await seedOrg(db, "ai-b");
});
afterAll(async () => {
  await teardown();
});

describe("audit_event_org_occurred_idx", () => {
  it("reads the newest 50 audit rows of an organisation through the index, without a sort", async () => {
    for (const org of [a, b]) {
      await db.execute(sql`
        insert into audit_event (org_id, actor_kind, channel, capability, entity, outcome, occurred_at)
        select ${org.orgId}::uuid, 'agent', 'agent', 'c', 'e', 'ok', now() - (g || ' seconds')::interval
        from generate_series(1, 10000) g
      `);
    }
    await db.execute(sql`analyze audit_event`);
    const plan = await db.execute(
      sql`explain (format json)
          select id from audit_event where org_id = ${a.orgId}::uuid
          order by occurred_at desc limit 50`,
    );
    const text = JSON.stringify(plan.rows);
    expect(text).toContain("audit_event_org_occurred_idx");
    expect(text).not.toContain('"Node Type":"Sort"');
  }, 60_000);
});
