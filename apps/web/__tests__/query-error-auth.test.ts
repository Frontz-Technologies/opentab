import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { VALUE } from "./helpers/query-error-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

vi.mock("@/lib/db", () => ({
  get db() {
    return db;
  },
}));

const EMAIL = "sample@example.com";

// Every query on users fails, so what Better Auth and its hooks throw is seen.
beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  await db.execute(sql`alter table "user" rename to "user_gone"`);
});
afterAll(() => teardown());

const shown = (e: unknown) => {
  const err = e as Error;
  const cause = err.cause as Error | undefined;
  return [err.message, err.stack, JSON.stringify(err), cause?.message]
    .concat(JSON.stringify(cause))
    .join("\n");
};

describe("a failed query in Better Auth", () => {
  it("leaves the adapter without its statement or values", async () => {
    const { auth } = await import("@/lib/auth-server");
    const { adapter } = await auth.$context;
    const find = () =>
      adapter.findOne({
        model: "user",
        where: [{ field: "email", value: EMAIL }],
      });
    // Caught inside the transaction: the transaction's adapter cleans too.
    const caught = () =>
      adapter.transaction(async (trx) => {
        return await trx
          .findOne({ model: "user", where: [{ field: "id", value: EMAIL }] })
          .catch((e: unknown) => e);
      });
    for (const run of [find, caught]) {
      const err = await run().catch((e: unknown) => e);
      expect((err as Error).name).toBe("QueryError");
      expect(shown(err)).not.toContain(EMAIL);
    }
  });

  it("leaves the hooks' own queries the same way", async () => {
    const { auth } = await import("@/lib/auth-server");
    const { options } = auth;
    const user = { id: VALUE, email: EMAIL, name: "A" };
    const runs = [
      () =>
        options.databaseHooks!.session!.create!.before!({
          userId: VALUE,
        } as never),
      () =>
        options.emailAndPassword!.sendResetPassword!({
          user: user as never,
          url: "u",
          token: "t",
        }),
      // The company cannot be made, and neither can the user be removed.
      () =>
        options.databaseHooks!.user!.create!.after!(
          user as never,
          null as never,
        ),
    ];
    for (const run of runs) {
      const err = await Promise.resolve()
        .then(run)
        .catch((e: unknown) => e);
      expect((err as Error).name).toMatch(/QueryError|ZodError/);
      expect(shown(err)).not.toContain(VALUE);
    }
  });
});
