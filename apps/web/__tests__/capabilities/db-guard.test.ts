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
    const { commandScope } = await import("@/lib/tenancy");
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

  it("allows the shared db outside a command", async () => {
    await expect(helperUsingSharedDb("outside")).resolves.toBeUndefined();
  });

  it("gives an after-commit hook the db, and fails a hook using the shared db", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(({ inOrg }) =>
            inOrg((hookDb) => helperUsingGiven(hookDb, "hook")),
          );
          ctx.afterCommit(({ inOrg }) =>
            inOrg(() => helperUsingSharedDb("hook-shared")),
          );
          return { id: "x" };
        },
      }),
    );
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(sharedDb),
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
    const names = (await db.select().from(contacts)).map((r) => r.displayName);
    expect(names).toContain("hook");
    expect(names).not.toContain("hook-shared");
    spy.mockRestore();
  });

  it("fails a function captured outside the command and called inside", async () => {
    const select = sharedDb.select;
    const execute = executorFor(
      createContactDef({
        handler: async () => {
          await select().from(contacts);
          return { id: "x" };
        },
      }),
    );
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(sharedDb),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
  });

  it("fails a sub-object captured outside the command and used inside", async () => {
    const { query } = sharedDb;
    const execute = executorFor(
      createContactDef({
        handler: async () => {
          await query.contacts.findMany();
          return { id: "x" };
        },
      }),
    );
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(sharedDb),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
  });

  it("fails a query builder started outside the command", async () => {
    const builder = sharedDb.select().from(contacts);
    const execute = executorFor(
      createContactDef({
        handler: async () => {
          await builder;
          return { id: "x" };
        },
      }),
    );
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(sharedDb),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
  });

  it("logs the guard message outside production", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({
        handler: async () => {
          await helperUsingSharedDb("bypass");
          return { id: "x" };
        },
      }),
    );
    await execute("create_contact", { name: "A" }, ctxFor(sharedDb));
    expect(String(spy.mock.calls[0]?.[0])).toContain(
      "shared db used inside capability create_contact",
    );
    spy.mockRestore();
  });
});
