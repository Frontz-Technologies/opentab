import { afterAll, beforeAll, describe } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { crossOrgCases, type CrossOrgDb } from "./document-cross-org-cases";

let db: TestDatabase;
let teardown: () => Promise<void>;

const pglite: CrossOrgDb = {
  async run(as, orgId, text) {
    try {
      if (as === "owner") {
        await db.execute(sql.raw(text));
        return;
      }
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', '', true)`,
        );
        await tx.execute(sql`set local role opentab_app`);
        await tx.execute(sql.raw(text));
      });
    } catch (e) {
      const err = e as Error & { cause?: Error };
      throw new Error(`${err.message} ${err.cause?.message ?? ""}`);
    }
  },
  async query(text) {
    return (await db.execute(sql.raw(text))).rows as Record<string, unknown>[];
  },
};

describe("document references stay inside one organisation (PGlite)", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  afterAll(async () => {
    await teardown();
  });
  crossOrgCases(pglite);
});
