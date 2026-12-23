import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { z } from "zod";
import { db as sharedDb } from "@/lib/db";
import type { Db } from "@opentab/db";
import { defineCapability, type HandlerContext } from "@/lib/capabilities";
import { currentTenant, guardSharedDb } from "@/lib/tenancy";
import { sql } from "drizzle-orm";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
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

function lookupDef(
  handler: (ctx: HandlerContext) => Promise<{ seen: boolean }>,
) {
  return defineCapability({
    name: "lookup_thing",
    entity: "contact",
    operation: "act",
    action: "lookup",
    target: "entity",
    effect: "read",
    title: "Lookup thing",
    description: "Looks a thing up without a database.",
    input: z.object({}).strict(),
    output: z.object({ seen: z.boolean() }),
    risk: "R0",
    permission: "books.read",
    surfaces: ["web"],
    db: "none",
    handler,
  });
}

describe('db: "none"', () => {
  it("runs with no tenant open and returns ok", async () => {
    let seenTenant: unknown = "unset";
    const execute = executorFor(
      lookupDef(async () => {
        seenTenant = currentTenant();
        return { seen: true };
      }),
    );
    const result = await execute("lookup_thing", {}, ctxFor(db));
    expect(result).toEqual({ ok: true, data: { seen: true } });
    expect(seenTenant).toBeUndefined();
  });

  // ctx.inOrg is how a db "none" read does its short database work.
  it("scopes short database work with ctx.inOrg, also on a guarded pool", async () => {
    const rows: unknown[] = [];
    const execute = executorFor(
      lookupDef(async (ctx) => {
        const res = await ctx.inOrg((tx) => tx.execute(sql`select 1 as n`));
        rows.push((res as { rows: unknown[] }).rows);
        return { seen: true };
      }),
    );
    for (const pool of [db, guardSharedDb(db)]) {
      const result = await execute("lookup_thing", {}, ctxFor(pool));
      expect(result).toEqual({ ok: true, data: { seen: true } });
    }
    expect(rows).toEqual([[{ n: 1 }], [{ n: 1 }]]);
  });

  it("checks permission and input before it runs", async () => {
    let ran = false;
    const execute = executorFor(
      lookupDef(async () => {
        ran = true;
        return { seen: true };
      }),
    );
    const bad = await execute("lookup_thing", { extra: 1 }, ctxFor(db));
    const denied = await execute(
      "lookup_thing",
      {},
      ctxFor(db, { role: "accountant", channel: "agent" }),
    );
    expect(bad.ok).toBe(false);
    expect(denied.ok).toBe(false);
    expect(ran).toBe(false);
  });

  it("fails with internal when the handler touches ctx.db", async () => {
    const execute = executorFor(
      lookupDef(async (ctx) => {
        await ctx.db.select();
        return { seen: true };
      }),
    );
    const result = await execute("lookup_thing", {}, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
  });

  // A helper using the shared pool inside a db "none" handler must throw, as in a command.
  it("fails with internal when a helper uses the shared db", async () => {
    const execute = executorFor(
      lookupDef(async () => {
        await sharedDb.select();
        return { seen: true };
      }),
    );
    const result = await execute("lookup_thing", {}, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
  });

  it("is refused inside a command, and never runs", async () => {
    let lookupRan = false;
    let nested: unknown;
    const execute = executorFor(
      lookupDef(async () => {
        lookupRan = true;
        return { seen: true };
      }),
      createContactDef({
        handler: async (ctx) => {
          nested = await execute("lookup_thing", {}, ctx);
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(nested).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(lookupRan).toBe(false);
    expect(result).toEqual({ ok: true, data: { id: "x" } });
  });
});
