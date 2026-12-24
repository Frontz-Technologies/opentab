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

  it("refreshes the layouts of a path that asks for it", async () => {
    const execute = executorFor(
      createContactDef({
        revalidate: () => ["/contacts", { path: "/", layout: true }],
        handler: async () => ({ id: "x" }),
      }),
    );
    await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(revalidatePath).toHaveBeenCalledWith("/contacts");
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("keeps the command committed when revalidate throws", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({
        revalidate: () => {
          throw new Error("bad path");
        },
        handler: async (ctx, input) => {
          const { contacts } = await import("@opentab/db/schema");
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
    const result = await execute("create_contact", { name: "RV1" }, ctxFor(db));
    expect(result).toMatchObject({ ok: true });
    expect(await contactCount(db)).toBe(before + 1);
    expect(spy.mock.calls.map((c) => String(c[0])).join("\n")).toContain(
      "capability.revalidate_failed",
    );
    spy.mockRestore();
  });

  it("does not call revalidate on a job call", async () => {
    const revalidate = vi.fn(() => ["/contacts"]);
    const execute = executorFor(
      createContactDef({ revalidate, surfaces: ["web", "job"] }),
    );
    vi.mocked(revalidatePath).mockClear();
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(db, { channel: "job" }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(revalidate).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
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

describe("nested commands", () => {
  it("refuses a command started inside a command, even a dry run", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const innerHook = vi.fn();
    let inner: unknown;
    const execute = executorFor(
      createContactDef({
        revalidate: () => ["/contacts"],
        handler: async (ctx) => {
          ctx.afterCommit(innerHook);
          inner = await execute("create_contact", { name: "inner" }, ctx);
          if (!(inner as { ok: boolean }).ok) throw new Error("nested");
          return { id: "x" };
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db), {
      dryRun: true,
    });
    expect(inner).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(await contactCount(db)).toBe(before);
    expect(innerHook).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(spy.mock.calls.map((c) => String(c[0])).join("\n")).toContain(
      "capability.nested_command",
    );
    spy.mockRestore();
  });
});
