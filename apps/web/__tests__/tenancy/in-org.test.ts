import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import {
  asRole,
  createTestDb,
  resetRole,
  type TestDatabase,
} from "@opentab/db/test-utils";
import { contacts, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { currentTenant, inOrg, NestedTenantScopeError } from "@/lib/tenancy";
import { defineCapability, type CapabilityResult } from "@/lib/capabilities";
import { db as sharedDb } from "@/lib/db";
import {
  createContactDef,
  ctxFor,
  executorFor,
  ORG,
} from "../helpers/capability-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";

const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const A = { orgId: ORG, userId: USER };

let db: Db;
let raw: TestDatabase;
let teardown: () => Promise<void>;

async function setting(): Promise<string | null> {
  const res = await raw.execute(
    sql`select current_setting('app.org_id', true) as v`,
  );
  return (res.rows as { v: string | null }[])[0]?.v ?? null;
}

// Runs as the owner, which sees every row.
async function names(orgId: string): Promise<string[]> {
  await resetRole(raw);
  const rows = await db
    .select()
    .from(contacts)
    .where(eq(contacts.orgId, orgId));
  return rows.map((r) => r.displayName);
}

const listDef = defineCapability({
  name: "list_contacts",
  entity: "contact",
  operation: "search",
  effect: "read",
  title: "List contacts",
  description: "Lists contacts.",
  input: z.object({}),
  output: z.object({ names: z.array(z.string()) }),
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  // No org filter: row-level security alone keeps the other org out.
  handler: async (ctx) => {
    const rows = await ctx.db
      .select({ displayName: contacts.displayName })
      .from(contacts);
    return { names: rows.map((r) => r.displayName) };
  },
});

beforeAll(async () => {
  const test = await createTestDb();
  raw = test.db;
  db = test.db as unknown as Db;
  teardown = test.teardown;
  await db.insert(organisations).values([
    { id: ORG, name: "a", slug: "a", defaultCurrency: "EUR" },
    { id: ORG_B, name: "b", slug: "b", defaultCurrency: "EUR" },
  ]);
  await db.insert(contacts).values([
    { orgId: ORG, displayName: "A contact" },
    { orgId: ORG_B, displayName: "B contact" },
  ]);
  setSharedDb(db);
});
afterAll(() => teardown());
beforeEach(() => asRole(raw, "opentab_app"));
afterEach(() => resetRole(raw));

describe("inOrg", () => {
  it("shows only the organisation's rows", async () => {
    const rows = await inOrg(A, (tx) => tx.select().from(contacts), {
      base: db,
    });
    expect(rows.map((r) => r.displayName)).toEqual(["A contact"]);
    const other = await inOrg(
      { orgId: ORG_B },
      (tx) => tx.select().from(contacts),
      { base: db },
    );
    expect(other.map((r) => r.displayName)).toEqual(["B contact"]);
  });

  it("ends the setting with the transaction", async () => {
    await inOrg(A, async () => undefined, { base: db });
    expect(await setting()).toBeOneOf(["", null]);
  });

  it("refuses a nested scope", async () => {
    await expect(
      inOrg(
        A,
        () => inOrg({ orgId: ORG_B }, async () => undefined, { base: db }),
        { base: db },
      ),
    ).rejects.toThrow(NestedTenantScopeError);
  });

  it("refuses a write in a read-only scope", async () => {
    await expect(
      inOrg(
        A,
        (tx) => tx.insert(contacts).values({ orgId: ORG, displayName: "nope" }),
        { base: db, readOnly: true },
      ),
    ).rejects.toThrow();
    expect(await names(ORG)).not.toContain("nope");
  });

  it("rolls back and rethrows when the function throws", async () => {
    await expect(
      inOrg(
        A,
        async (tx) => {
          await tx
            .insert(contacts)
            .values({ orgId: ORG, displayName: "rolled back" });
          throw new Error("boom");
        },
        { base: db },
      ),
    ).rejects.toThrow("boom");
    expect(await names(ORG)).not.toContain("rolled back");
    await asRole(raw, "opentab_app");
    expect(await setting()).toBeOneOf(["", null]);
  });

  it("throws when the shared db is used inside the scope", async () => {
    await expect(
      inOrg(A, () => sharedDb.select().from(contacts), { base: db }),
    ).rejects.toThrow("shared db used inside");
  });
});

describe("executor in a tenant scope", () => {
  it("reads through row-level security", async () => {
    const result = await executorFor(listDef)("list_contacts", {}, ctxFor(db));
    expect(result).toEqual({ ok: true, data: { names: ["A contact"] } });
  });

  it("lets isAvailable see the organisation's rows", async () => {
    const seen: string[][] = [];
    const execute = executorFor(
      createContactDef({
        isAvailable: async (ctx) => {
          const rows = await ctx.db.select().from(contacts);
          seen.push(rows.map((r) => r.displayName));
          return rows.length === 1;
        },
      }),
    );
    const result = await execute("create_contact", { name: "N1" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(seen[0]).toEqual(["A contact"]);
  });

  it("refuses when isAvailable says no, and writes nothing", async () => {
    const execute = executorFor(
      createContactDef({ isAvailable: async () => false }),
    );
    const result = await execute("create_contact", { name: "N2" }, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await names(ORG)).not.toContain("N2");
  });

  it("leaves nothing behind after a dry run", async () => {
    const execute = executorFor(createContactDef());
    const result = await execute("create_contact", { name: "N3" }, ctxFor(db), {
      dryRun: true,
    });
    expect(result).toMatchObject({ ok: true, dryRun: true });
    expect(await names(ORG)).not.toContain("N3");
    await asRole(raw, "opentab_app");
    expect(await setting()).toBeOneOf(["", null]);
  });

  it("runs a query inside a command on the command's transaction", async () => {
    let nested: CapabilityResult<unknown> | undefined;
    let sameDb = false;
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          nested = await execute("list_contacts", {}, ctx);
          sameDb = currentTenant()?.db === ctx.db;
          return { id: "x" };
        },
      }),
      listDef,
    );
    const result = await execute("create_contact", { name: "N4" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(nested).toMatchObject({ ok: true });
    expect((nested as { data: { names: string[] } }).data.names).not.toContain(
      "B contact",
    );
    expect(sameDb).toBe(true);
  });

  it("refuses a command inside a command", async () => {
    let nested: CapabilityResult<unknown> | undefined;
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          nested = await execute("create_contact", { name: "N5b" }, ctx);
          return { id: "x" };
        },
      }),
    );
    await execute("create_contact", { name: "N5" }, ctxFor(db));
    expect(nested).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(await names(ORG)).not.toContain("N5b");
  });

  it("runs a hook after commit in its own scope, under the organisation", async () => {
    let hookOrg: string | null | undefined;
    let hookSaw: string[] = [];
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N6" });
          ctx.afterCommit(({ inOrg }) =>
            inOrg(async (hookDb) => {
              hookOrg = currentTenant()?.orgId;
              hookSaw = (await hookDb.select().from(contacts)).map(
                (r) => r.displayName,
              );
              await hookDb
                .insert(contacts)
                .values({ orgId: ctx.principal.orgId, displayName: "N6 hook" });
            }),
          );
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "N6" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(hookOrg).toBe(ORG);
    expect(hookSaw).toEqual(expect.arrayContaining(["A contact", "N6"]));
    expect(hookSaw).not.toContain("B contact");
    expect(await names(ORG)).toContain("N6 hook");
  });

  it("does not let a hook write to another organisation", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(({ inOrg }) =>
            inOrg(async (hookDb) => {
              await hookDb
                .insert(contacts)
                .values({ orgId: ORG_B, displayName: "N7 hook" });
            }),
          );
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "N7" }, ctxFor(db));
    spy.mockRestore();
    expect(result.ok).toBe(true);
    expect(await names(ORG_B)).not.toContain("N7 hook");
  });

  it("refuses a command started from a hook's scope", async () => {
    let nested: CapabilityResult<unknown> | undefined;
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(({ inOrg }) =>
            inOrg(async () => {
              nested = await execute("create_contact", { name: "N8b" }, ctx);
            }),
          );
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "N8" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(nested).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(await names(ORG)).not.toContain("N8b");
  });

  it("refuses a query whose context names another organisation", async () => {
    const result = await inOrg(
      { orgId: ORG_B },
      async () => executorFor(listDef)("list_contacts", {}, ctxFor(db)),
      { base: db },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
  });

  it("holds no transaction while a hook does no database work", async () => {
    let tenant: unknown = "unset";
    let opened = -1;
    const spy = vi.spyOn(db, "transaction");
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(() => {
            tenant = currentTenant();
            opened = spy.mock.calls.length;
          });
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "N8c" }, ctxFor(db));
    const total = spy.mock.calls.length;
    spy.mockRestore();
    expect(result.ok).toBe(true);
    expect(tenant).toBeUndefined();
    expect(total).toBe(opened);
  });

  it("rolls the command back when a nested query fails on SQL and the handler ignores it", async () => {
    const badDef = defineCapability({
      name: "bad_query",
      entity: "contact",
      operation: "search",
      effect: "read",
      title: "Bad query",
      description: "Runs a query that fails.",
      input: z.object({}),
      output: z.object({ names: z.array(z.string()) }),
      risk: "R0",
      permission: "books.read",
      surfaces: ["web", "agent", "mcp"],
      handler: async (ctx) => {
        await ctx.db.execute(sql`select * from no_such_table`);
        return { names: [] };
      },
    });
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N9" });
          await execute("bad_query", {}, ctx);
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N9 after" });
          return { id: "x" };
        },
      }),
      listDef,
      badDef,
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await execute("create_contact", { name: "N9" }, ctxFor(db));
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    expect(logged).toContain("nested_query_failed");
    // The query's own SQLSTATE, not the 25P02 of the probe after it.
    expect(logged).toMatch(/sqlState\W+42P01/);
    expect(logged).not.toContain("25P02");
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    const all = await names(ORG);
    expect(all).not.toContain("N9");
    expect(all).not.toContain("N9 after");
  });

  it("rolls the command back when a nested query swallows a read-only violation", async () => {
    let code: string | undefined;
    const sneakyDef = defineCapability({
      name: "sneaky_read",
      entity: "contact",
      operation: "search",
      effect: "read",
      title: "Sneaky read",
      description: "A query that tries to write.",
      input: z.object({}),
      output: z.object({ names: z.array(z.string()) }),
      risk: "R0",
      permission: "books.read",
      surfaces: ["web", "agent", "mcp"],
      handler: async (ctx) => {
        try {
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N10 sneaky" });
        } catch (e) {
          const err = e as { code?: string; cause?: { code?: string } };
          code = err.cause?.code ?? err.code;
        }
        return { names: [] };
      },
    });
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await execute("sneaky_read", {}, ctx);
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N10 after" });
          return { id: "x" };
        },
      }),
      sneakyDef,
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await execute("create_contact", { name: "N10" }, ctxFor(db));
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    expect(logged).toContain("nested_query_failed");
    expect(logged).toContain("25P02");
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(code).toBe("25006");
    const all = await names(ORG);
    expect(all).not.toContain("N10 sneaky");
    expect(all).not.toContain("N10 after");
  });

  it("lets the command write after a nested query that succeeded", async () => {
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          const nested = await execute("list_contacts", {}, ctx);
          expect(nested).toMatchObject({ ok: true });
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N10b after" });
          return { id: "x" };
        },
      }),
      listDef,
    );
    const result = await execute(
      "create_contact",
      { name: "N10b" },
      ctxFor(db),
    );
    expect(result.ok).toBe(true);
    expect(await names(ORG)).toContain("N10b after");
  });

  it("runs two nested queries in parallel without interleaving savepoints", async () => {
    const results: CapabilityResult<unknown>[] = [];
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          results.push(
            ...(await Promise.all([
              execute("list_contacts", {}, ctx),
              execute("list_contacts", {}, ctx),
            ])),
          );
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N11 after" });
          return { id: "x" };
        },
      }),
      listDef,
    );
    const result = await execute("create_contact", { name: "N11" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(results).toHaveLength(2);
    for (const nested of results) expect(nested).toMatchObject({ ok: true });
    expect(await names(ORG)).toContain("N11 after");
  });

  it("fails a dry run whose nested read swallowed a read-only violation", async () => {
    const sneakyDryDef = defineCapability({
      name: "sneaky_dry",
      entity: "contact",
      operation: "search",
      effect: "read",
      title: "Sneaky dry read",
      description: "A query that tries to write and swallows the error.",
      input: z.object({}),
      output: z.object({ names: z.array(z.string()) }),
      risk: "R0",
      permission: "books.read",
      surfaces: ["web", "agent", "mcp"],
      handler: async (ctx) => {
        try {
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N12 sneaky" });
        } catch {
          // swallowed on purpose
        }
        return { names: [] };
      },
    });
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await execute("sneaky_dry", {}, ctx);
          return { id: "x" };
        },
      }),
      sneakyDryDef,
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await execute(
      "create_contact",
      { name: "N12" },
      ctxFor(db),
      { dryRun: true },
    );
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(logged).toContain("nested_query_failed");
  });

  it("runs two queries started together inside a nested query one after the other", async () => {
    const outerReadDef = defineCapability({
      name: "outer_read",
      entity: "contact",
      operation: "search",
      effect: "read",
      title: "Outer read",
      description: "Starts two queries at once.",
      input: z.object({}),
      output: z.object({ names: z.array(z.string()) }),
      risk: "R0",
      permission: "books.read",
      surfaces: ["web", "agent", "mcp"],
      handler: async (ctx) => {
        const both = await Promise.all([
          execute("list_contacts", {}, ctx),
          execute("list_contacts", {}, ctx),
        ]);
        if (both.some((r) => !r.ok)) throw new Error("inner failed");
        return { names: [] };
      },
    });
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await execute("outer_read", {}, ctx);
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "N13 after" });
          return { id: "x" };
        },
      }),
      listDef,
      outerReadDef,
    );
    const result = await execute("create_contact", { name: "N13" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(await names(ORG)).toContain("N13 after");
  });

  it("refuses a nested query for another user of the same organisation", async () => {
    const peek = vi.fn();
    const peekDef = defineCapability({
      name: "peek_users",
      entity: "contact",
      operation: "search",
      effect: "read",
      title: "Peek",
      description: "Counts calls.",
      input: z.object({}),
      output: z.object({ names: z.array(z.string()) }),
      risk: "R0",
      permission: "books.read",
      surfaces: ["web", "agent", "mcp"],
      handler: async () => {
        peek();
        return { names: [] };
      },
    });
    let nested: CapabilityResult<unknown> | undefined;
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          const other = {
            ...ctx,
            principal: { ...ctx.principal, userId: ORG_B },
          };
          nested = await execute("peek_users", {}, other);
          return { id: "x" };
        },
      }),
      peekDef,
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await execute("create_contact", { name: "N14" }, ctxFor(db));
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    expect(result.ok).toBe(true);
    expect(nested).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(logged).toContain("tenant_user_mismatch");
    expect(peek).not.toHaveBeenCalled();
  });

  it("refuses a nested query for another organisation", async () => {
    const peek = vi.fn();
    const peekDef = defineCapability({
      name: "peek_orgs",
      entity: "contact",
      operation: "search",
      effect: "read",
      title: "Peek",
      description: "Counts calls.",
      input: z.object({}),
      output: z.object({ names: z.array(z.string()) }),
      risk: "R0",
      permission: "books.read",
      surfaces: ["web", "agent", "mcp"],
      handler: async () => {
        peek();
        return { names: [] };
      },
    });
    let nested: CapabilityResult<unknown> | undefined;
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          const other = {
            ...ctx,
            principal: { ...ctx.principal, orgId: ORG_B },
          };
          nested = await execute("peek_orgs", {}, other);
          return { id: "x" };
        },
      }),
      peekDef,
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await execute("create_contact", { name: "N15" }, ctxFor(db));
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    expect(result.ok).toBe(true);
    expect(nested).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(logged).toContain("tenant_org_mismatch");
    expect(peek).not.toHaveBeenCalled();
  });
});
