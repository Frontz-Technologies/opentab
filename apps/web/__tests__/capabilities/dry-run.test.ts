import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import type { Db } from "@opentab/db";
import { revalidatePath } from "next/cache";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  contactCount,
  createContactDef,
  ctxFor,
  executorFor,
  setupDb,
} from "../helpers/capability-fixtures";

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

describe("dry run", () => {
  it("returns the planned result and writes nothing", async () => {
    const hook = vi.fn();
    const execute = executorFor(
      createContactDef({
        revalidate: () => ["/contacts"],
        handler: async (ctx, input) => {
          const { contacts } = await import("@opentab/db/schema");
          ctx.afterCommit(hook);
          const [row] = await ctx.db
            .insert(contacts)
            .values({
              orgId: ctx.principal.orgId,
              displayName: (input as { name: string }).name,
            })
            .returning({ id: contacts.id });
          return { id: row.id };
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db), {
      dryRun: true,
    });
    expect(result).toMatchObject({ ok: true, dryRun: true });
    expect((result as { data: { id: string } }).data.id).toEqual(
      expect.any(String),
    );
    expect(await contactCount(db)).toBe(before);
    expect(hook).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("a real run writes, runs the hook and revalidates", async () => {
    const hook = vi.fn();
    const execute = executorFor(
      createContactDef({
        revalidate: () => ["/contacts"],
        handler: async (ctx) => {
          ctx.afterCommit(hook);
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toEqual({ ok: true, data: { id: "x" } });
    expect(hook).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledWith("/contacts");
  });

  it("refuses a dry run when the capability opts out", async () => {
    const execute = executorFor(createContactDef({ dryRun: false }));
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db), {
      dryRun: true,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "dry_run_unsupported" },
    });
    expect(await contactCount(db)).toBe(before);
  });

  it("still checks permission on a dry run", async () => {
    const execute = executorFor(createContactDef());
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(db, { role: "accountant" }),
      { dryRun: true },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
});
