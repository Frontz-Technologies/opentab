import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { z } from "zod";
import type { Db } from "@opentab/db";
import {
  CapabilityError,
  defineCapability,
  type HandlerContext,
} from "@/lib/capabilities";
import { currentTenant } from "@/lib/tenancy";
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

function prepareDef(
  prepare: (input: { name: string }) => Promise<{ token: string }>,
  handler: (
    ctx: HandlerContext,
    input: { name: string },
    prepared: { token: string },
  ) => Promise<{ id: string }>,
) {
  return defineCapability({
    name: "prepare_thing",
    entity: "contact",
    operation: "create",
    effect: "write",
    title: "Prepare thing",
    description: "Prepares before a transaction opens.",
    input: z.object({ name: z.string() }).strict(),
    output: z.object({ id: z.string() }),
    risk: "R1",
    permission: "books.write",
    surfaces: ["web"],
    prepare,
    handler,
  });
}

describe("prepare", () => {
  it("runs before the tenant opens and hands its result to the handler", async () => {
    let tenantInPrepare: unknown = "unset";
    let tenantInHandler: unknown = "unset";
    const execute = executorFor(
      prepareDef(
        async () => {
          tenantInPrepare = currentTenant();
          return { token: "p" };
        },
        async (_ctx, _input, prepared) => {
          tenantInHandler = currentTenant();
          return { id: prepared.token };
        },
      ),
    );
    const result = await execute("prepare_thing", { name: "A" }, ctxFor(db));
    expect(result).toEqual({ ok: true, data: { id: "p" } });
    expect(tenantInPrepare).toBeUndefined();
    expect(tenantInHandler).toBeDefined();
  });

  it("does not run when the surface is unavailable or the input is invalid", async () => {
    let prepared = false;
    const execute = executorFor(
      prepareDef(
        async () => {
          prepared = true;
          return { token: "p" };
        },
        async () => ({ id: "x" }),
      ),
    );
    const denied = await execute(
      "prepare_thing",
      { name: "A" },
      ctxFor(db, { channel: "agent" }),
    );
    const bad = await execute(
      "prepare_thing",
      { name: "A", extra: 1 },
      ctxFor(db),
    );
    expect(denied.ok).toBe(false);
    expect(bad.ok).toBe(false);
    expect(prepared).toBe(false);
  });

  it("does not run for a role without the permission", async () => {
    let prepared = false;
    const execute = executorFor(
      prepareDef(
        async () => {
          prepared = true;
          return { token: "p" };
        },
        async () => ({ id: "x" }),
      ),
    );
    const r = await execute(
      "prepare_thing",
      { name: "A" },
      ctxFor(db, { role: "accountant" }),
    );
    expect(r.ok === false && r.error.code).toBe("forbidden");
    expect(prepared).toBe(false);
  });

  it("turns an error from prepare into a result and never runs the handler", async () => {
    let handlerRan = false;
    const execute = executorFor(
      prepareDef(
        async () => {
          throw new CapabilityError("external_failed", "x");
        },
        async () => {
          handlerRan = true;
          return { id: "x" };
        },
      ),
    );
    const result = await execute("prepare_thing", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "external_failed" },
    });
    expect(handlerRan).toBe(false);
  });

  it("is refused inside a command, and never runs", async () => {
    let prepared = false;
    let nested: unknown;
    const execute = executorFor(
      prepareDef(
        async () => {
          prepared = true;
          return { token: "p" };
        },
        async () => ({ id: "x" }),
      ),
      createContactDef({
        handler: async (ctx) => {
          nested = await execute("prepare_thing", { name: "A" }, ctx);
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(nested).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(prepared).toBe(false);
    expect(result).toEqual({ ok: true, data: { id: "x" } });
  });

  it("makes no outside call for a switched-off capability or a refused preview", async () => {
    let prepared = 0;
    const base = prepareDef(
      async () => {
        prepared++;
        return { token: "p" };
      },
      async () => ({ id: "x" }),
    );
    const off = { ...base, name: "off_thing", isAvailable: async () => false };
    const noPreview = {
      ...base,
      name: "no_preview_thing",
      dryRun: false as const,
    };
    const execute = executorFor(off, noPreview);
    const a = await execute("off_thing", { name: "A" }, ctxFor(db));
    const b = await execute("no_preview_thing", { name: "A" }, ctxFor(db), {
      dryRun: true,
    });
    expect(a).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(b).toMatchObject({
      ok: false,
      error: { code: "dry_run_unsupported" },
    });
    expect(prepared).toBe(0);
  });

  it("refuses a read with prepare inside a command, and never runs it", async () => {
    let prepared = false;
    let nested: unknown;
    const lookup = defineCapability({
      name: "look_thing",
      entity: "contact",
      operation: "act",
      action: "look",
      target: "entity",
      effect: "read",
      title: "Look thing",
      description: "A read that prepares.",
      input: z.object({ name: z.string() }).strict(),
      output: z.object({ id: z.string() }),
      risk: "R0",
      permission: "books.read",
      surfaces: ["web"],
      prepare: async () => {
        prepared = true;
        return { token: "p" };
      },
      handler: async () => ({ id: "x" }),
    });
    const execute = executorFor(
      lookup,
      createContactDef({
        handler: async (ctx) => {
          nested = await execute("look_thing", { name: "A" }, ctx);
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(nested).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(prepared).toBe(false);
    expect(result).toEqual({ ok: true, data: { id: "x" } });
  });
});
