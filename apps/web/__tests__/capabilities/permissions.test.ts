import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { z } from "zod";
import { contacts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { defineCapability, type Capability } from "@/lib/capabilities";
import {
  ForbiddenError,
  PERMISSIONS,
  can,
  type Permission,
  type Role,
} from "@/lib/permissions";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  contactCount,
  createContactDef,
  ctxFor,
  executorFor,
  setupDb,
} from "../helpers/capability-fixtures";

const ROLES: Role[] = ["owner", "admin", "member", "accountant"];
const PERMS = Object.keys(PERMISSIONS) as Permission[];

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

describe("permission check", () => {
  for (const permission of PERMS) {
    for (const role of ROLES) {
      const allowed = can(role, permission);
      it(`${role} ${allowed ? "may" : "may not"} run a command needing ${permission}`, async () => {
        const execute = executorFor(createContactDef({ permission }));
        const before = await contactCount(db);
        const result = await execute(
          "create_contact",
          { name: "A" },
          ctxFor(db, { role }),
        );
        if (allowed) {
          expect(result.ok).toBe(true);
          expect(await contactCount(db)).toBe(before + 1);
        } else {
          expect(result).toMatchObject({
            ok: false,
            error: { code: "forbidden" },
          });
          expect(await contactCount(db)).toBe(before);
        }
      });
    }
  }

  it("refuses before parsing the input", async () => {
    const execute = executorFor(createContactDef());
    const result = await execute(
      "create_contact",
      { name: 5 },
      ctxFor(db, { role: "accountant" }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
});

describe("surface", () => {
  it("refuses a channel not in surfaces", async () => {
    const execute = executorFor(createContactDef({ surfaces: ["web"] }));
    const result = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(db, { channel: "agent" }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("refuses a hidden capability (no surfaces) on every channel", async () => {
    const execute = executorFor(createContactDef({ surfaces: [] }));
    for (const channel of ["web", "agent", "mcp"] as const) {
      const result = await execute(
        "create_contact",
        { name: "A" },
        ctxFor(db, { channel }),
      );
      expect(result).toMatchObject({
        ok: false,
        error: { code: "unavailable" },
      });
    }
  });

  it("refuses an unknown capability", async () => {
    const result = await executorFor()("nope", {}, ctxFor(db));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });
});

describe("R3 on agent and mcp", () => {
  const r3 = () =>
    createContactDef({ risk: "R3", surfaces: ["web", "agent", "mcp"] });

  for (const channel of ["agent", "mcp"] as const) {
    it(`refuses at run time on ${channel} even if surfaces allows it`, async () => {
      const before = await contactCount(db);
      const result = await executorFor(r3())(
        "create_contact",
        { name: "A" },
        ctxFor(db, { channel }),
      );
      expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
      expect(await contactCount(db)).toBe(before);
    });
  }

  it("runs on web", async () => {
    const result = await executorFor(r3())(
      "create_contact",
      { name: "A" },
      ctxFor(db),
    );
    expect(result.ok).toBe(true);
  });

  function stateError(): Capability {
    return defineCapability({
      name: "void_thing",
      entity: "contact",
      operation: "act",
      action: "void",
      target: "entity",
      effect: "write",
      title: "t",
      description: "d",
      input: z.object({}),
      output: z.object({}),
      risk: "R2",
      permission: "books.write",
      surfaces: ["web", "agent", "mcp"],
      handler: async () => {
        const { CapabilityError } = await import("@/lib/capabilities");
        throw new CapabilityError("invalid_state", "Not voidable", {
          nextActions: ["create_contact", "no_such_capability", "wipe_contact"],
        });
      },
    });
  }
  const wipe = () =>
    createContactDef({
      name: "wipe_contact",
      risk: "R3",
      surfaces: ["web", "agent"],
    });

  it("keeps registered next actions on web and drops unknown ones", async () => {
    const execute = executorFor(createContactDef(), stateError(), wipe());
    const result = await execute("void_thing", {}, ctxFor(db));
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "invalid_state",
        nextActions: ["create_contact", "wipe_contact"],
      },
    });
  });

  it("drops an R3 next action on the agent channel", async () => {
    const execute = executorFor(createContactDef(), stateError(), wipe());
    const result = await execute(
      "void_thing",
      {},
      ctxFor(db, { channel: "agent" }),
    );
    expect(result).toMatchObject({
      ok: false,
      error: { nextActions: ["create_contact"] },
    });
  });
});

describe("one error model", () => {
  it("maps a stray ForbiddenError to forbidden and writes nothing", async () => {
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "x" });
          throw new ForbiddenError();
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await contactCount(db)).toBe(before);
  });
});
