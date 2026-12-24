import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDbAt } from "../test-utils";

describe("createTestDbAt", () => {
  it("stops after the named migration and upgrade runs the rest", async () => {
    const at = await createTestDbAt("_audit_events");
    try {
      const has = async () =>
        (
          await at.db.execute(
            sql`select 1 from information_schema.columns where table_name = 'user' and column_name = 'is_demo'`,
          )
        ).rows.length;
      expect(await has()).toBe(0);
      await at.upgrade();
      expect(await has()).toBe(1);
    } finally {
      await at.teardown();
    }
  }, 60_000);

  it("refuses a name that is no migration", async () => {
    await expect(createTestDbAt("_no_such_migration")).rejects.toThrow(
      "no migration ends with _no_such_migration",
    );
  });
});
