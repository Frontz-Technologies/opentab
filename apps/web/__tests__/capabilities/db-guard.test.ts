import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { contacts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  contactCount,
  createContactDef,
  ctxFor,
  executorFor,
  setupDb,
  ORG,
} from "../helpers/capability-fixtures";

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

// A domain helper that forgot to take the transaction.
async function helperUsingSharedDb(name: string) {
  await sharedDb.insert(contacts).values({ orgId: ORG, displayName: name });
}
async function helperUsingGiven(given: Db, name: string) {
  await given.insert(contacts).values({ orgId: ORG, displayName: name });
}

describe("shared db guard", () => {
  it("fails a command whose helper uses the shared db", async () => {
    const execute = executorFor(
      createContactDef({
        handler: async () => {
          await helperUsingSharedDb("bypass");
          return { id: "x" };
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(sharedDb),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(await contactCount(db)).toBe(before);
  });

  it("names the capability in the thrown error", async () => {
    const { commandScope } = await import("@/lib/db-scope");
    await expect(
      commandScope.run({ capability: "create_contact" }, () =>
        helperUsingSharedDb("x"),
      ),
    ).rejects.toThrow(
      "shared db used inside capability create_contact; pass ctx.db",
    );
  });

  it("passes when the helper is given ctx.db", async () => {
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await helperUsingGiven(ctx.db, "ok");
          return { id: "x" };
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(sharedDb),
    );
    expect(result.ok).toBe(true);
    expect(await contactCount(db)).toBe(before + 1);
  });

  it("allows the shared db outside a command and in after-commit hooks", async () => {
    await expect(helperUsingSharedDb("outside")).resolves.toBeUndefined();
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(() => helperUsingSharedDb("hook"));
          return { id: "x" };
        },
      }),
    );
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(sharedDb),
    );
    expect(result.ok).toBe(true);
  });
});
