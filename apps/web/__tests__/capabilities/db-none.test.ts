import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { z } from "zod";
import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  createExecutor,
  defineCapability,
  defineEntity,
  defineRegistry,
} from "@/lib/capabilities";
import { currentTenant } from "@/lib/tenancy";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  createContactDef,
  ctxFor,
  setupDb,
} from "../helpers/capability-fixtures";

const entity = defineEntity({
  name: "contact",
  title: "Contact",
  description: "d",
  singleton: false,
});

const seen: { tenantOpen?: boolean; inOrgRows?: unknown } = {};

const outside = defineCapability({
  name: "call_outside",
  entity: "contact",
  operation: "act",
  action: "call_outside",
  target: "entity",
  effect: "read",
  title: "t",
  description: "d",
  input: z.object({ touchDb: z.boolean().optional() }).strict(),
  output: z.object({ ok: z.literal(true) }),
  risk: "R0",
  permission: "books.read",
  surfaces: ["web"],
  db: "none",
  handler: async (ctx, input) => {
    seen.tenantOpen = currentTenant() !== undefined;
    if (input.touchDb) await ctx.db.execute(sql`select 1`);
    const res = await ctx.inOrg((db) => db.execute(sql`select 1 as n`));
    seen.inOrgRows = (res as { rows: unknown[] }).rows;
    return { ok: true as const };
  },
});

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

const run = (input: unknown, over = {}) =>
  createExecutor(defineRegistry([entity], [outside, createContactDef()]))(
    "call_outside",
    input,
    ctxFor(db, over),
  );

describe("db none", () => {
  it("runs the handler with no transaction open and scopes on demand", async () => {
    expect((await run({})).ok).toBe(true);
    expect(seen.tenantOpen).toBe(false);
    expect(seen.inOrgRows).toEqual([{ n: 1 }]);
  });

  it("refuses ctx.db, and still checks permission and input first", async () => {
    const r = await run({ touchDb: true });
    expect(r.ok === false && r.error.code).toBe("internal");
    expect((await run({ extra: 1 })).ok).toBe(false);
    const denied = await run({}, { role: "accountant", channel: "agent" });
    expect(denied.ok === false && denied.error.code).toBe("unavailable");
  });

  it("is refused inside a command, where a transaction is open", async () => {
    const caller = defineCapability({
      name: "call_inside",
      entity: "contact",
      operation: "create",
      effect: "write",
      title: "t",
      description: "d",
      input: z.object({}).strict(),
      output: z.object({ id: z.string() }),
      risk: "R1",
      permission: "books.write",
      surfaces: ["web"],
      handler: async (ctx) => {
        const r = await createExecutor(defineRegistry([entity], [outside]))(
          "call_outside",
          {},
          ctx,
        );
        if (r.ok) throw new Error("ran inside a transaction");
        return { id: "x" };
      },
    });
    const r = await createExecutor(defineRegistry([entity], [caller, outside]))(
      "call_inside",
      {},
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
  });
});
