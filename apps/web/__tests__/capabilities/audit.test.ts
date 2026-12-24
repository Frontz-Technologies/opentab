import {
  afterAll,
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

import { sql } from "drizzle-orm";
import { z } from "zod";
import { auditEvents, contacts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  CapabilityError,
  type Capability,
  type HandlerContext,
} from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  contactCount,
  createContactDef,
  ctxFor,
  executorFor,
  ORG,
  setupDb,
} from "../helpers/capability-fixtures";

const U1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const U2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.execute(sql`delete from audit_event`);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const rows = () => db.select().from(auditEvents);
const writeThen = (then: () => unknown) => async (ctx: HandlerContext) => {
  await ctx.db
    .insert(contacts)
    .values({ orgId: ctx.principal.orgId, displayName: "kept?" });
  return then();
};
const throwing = (e: unknown) => async () => {
  throw e;
};

describe("a successful command", () => {
  it("writes one ok row with the entity id, hash and actor", async () => {
    const execute = executorFor(createContactDef());
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result.ok).toBe(true);
    const [row, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      orgId: ORG,
      actorKind: "user",
      channel: "web",
      capability: "create_contact",
      entity: "contact",
      outcome: "ok",
      entityId: (result as { data: { id: string } }).data.id,
    });
    expect(row?.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stores no hash for a command with secretInput", async () => {
    const execute = executorFor(createContactDef({ secretInput: true }));
    await execute("create_contact", { name: "A" }, ctxFor(db));
    expect((await rows())[0]).toMatchObject({ outcome: "ok", inputHash: null });
  });

  it("rolls the command back when the ok row cannot be written", async () => {
    await db.execute(sql`create function fail_ok() returns trigger as $$
      begin if new.outcome = 'ok' then raise exception 'no ok'; end if; return new; end $$ language plpgsql`);
    await db.execute(
      sql`create trigger fail_ok before insert on audit_event for each row execute function fail_ok()`,
    );
    try {
      const before = await contactCount(db);
      const execute = executorFor(createContactDef());
      const result = await execute("create_contact", { name: "A" }, ctxFor(db));
      expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
      expect(await contactCount(db)).toBe(before);
      expect((await rows()).map((r) => r.outcome)).toEqual(["internal"]);
    } finally {
      await db.execute(sql`drop trigger fail_ok on audit_event`);
    }
  });
});

describe("a refused command writes one row and no business row", () => {
  const cases: [
    string,
    Partial<Capability>,
    object,
    object,
    string,
    boolean,
  ][] = [
    [
      "wrong surface",
      { surfaces: ["web"] },
      { channel: "agent" },
      { name: "A" },
      "unavailable",
      false,
    ],
    [
      "R3 on an agent",
      { risk: "R3", surfaces: ["web", "agent"] },
      { channel: "agent" },
      { name: "A" },
      "forbidden",
      false,
    ],
    ["role", {}, { role: "accountant" }, { name: "A" }, "forbidden", false],
    ["bad input", {}, {}, { name: "" }, "invalid_input", false],
    [
      "switched off",
      { isAvailable: () => false },
      {},
      { name: "A" },
      "unavailable",
      true,
    ],
    [
      "prepare",
      { prepare: throwing(new CapabilityError("conflict", "x")) },
      {},
      { name: "A" },
      "conflict",
      true,
    ],
    [
      "handler",
      { handler: writeThen(throwing(new CapabilityError("not_found", "x"))) },
      {},
      { name: "A" },
      "not_found",
      true,
    ],
    [
      "bad output",
      { handler: writeThen(() => ({ id: 5 })) },
      {},
      { name: "A" },
      "internal",
      true,
    ],
  ];
  it.each(cases)("%s", async (_n, def, ctxOver, input, code, hashed) => {
    const before = await contactCount(db);
    const execute = executorFor(createContactDef(def));
    const result = await execute("create_contact", input, ctxFor(db, ctxOver));
    expect(result).toMatchObject({ ok: false, error: { code } });
    const found = await rows();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ outcome: code, entityId: null });
    expect(found[0]?.inputHash === null).toBe(!hashed);
    expect(await contactCount(db)).toBe(before);
  });

  it("writes none for a query, a dry run, an unknown name or a nested command", async () => {
    const child = createContactDef({ name: "create_other" });
    const parent = createContactDef({
      name: "create_contact",
      handler: async (ctx) => {
        const nested = await execute("create_other", { name: "n" }, ctx);
        expect(nested).toMatchObject({ ok: false });
        return { id: "p" };
      },
    });
    const query = createContactDef({
      name: "search_contact",
      operation: "search",
      effect: "read",
      risk: "R0",
      handler: async () => ({ id: "q" }),
    });
    const noPreview = createContactDef({ name: "create_third", dryRun: false });
    const execute = executorFor(parent, child, query, noPreview);
    const ctx = ctxFor(db);
    await execute("search_contact", {}, ctx);
    await execute("create_third", { name: "A" }, ctx, { dryRun: true });
    await execute("create_other", { name: "A" }, ctx, { dryRun: true });
    await execute("missing_thing", {}, ctx);
    expect(await rows()).toEqual([]);
    await execute("create_contact", { name: "A" }, ctx);
    expect((await rows()).map((r) => r.capability)).toEqual(["create_contact"]);
  });

  it("gives a failed hook a second row and no third", async () => {
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(
            throwing(new CapabilityError("external_failed", "x")),
          );
          return { id: "h" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "external_failed" },
    });
    expect((await rows()).map((r) => r.outcome).sort()).toEqual([
      "external_failed",
      "ok",
    ]);
  });
});

describe("a refusal row that cannot be written", () => {
  it("logs capability.audit_failed and returns the original refusal", async () => {
    await db.execute(sql`create or replace function fail_all() returns trigger as $$
      begin raise exception 'no rows'; end $$ language plpgsql`);
    await db.execute(
      sql`create trigger fail_all before insert on audit_event for each row execute function fail_all()`,
    );
    try {
      const execute = executorFor(createContactDef());
      const result = await execute("create_contact", { name: "" }, ctxFor(db));
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
      const lines = vi
        .mocked(console.error)
        .mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes("capability.audit_failed"))).toBe(
        true,
      );
    } finally {
      await db.execute(sql`drop trigger fail_all on audit_event`);
    }
  });
});

describe("secrets", () => {
  it("keeps a password out of the rows and the log lines", async () => {
    const secret = "hunter2-very-secret";
    const execute = executorFor(
      createContactDef({
        secretInput: true,
        input: z.object({ name: z.string(), password: z.string() }),
        handler: async () => {
          throw new Error("boom");
        },
      }),
    );
    await execute(
      "create_contact",
      { name: "A", password: secret },
      ctxFor(db),
    );
    await execute("create_contact", { name: "A" }, ctxFor(db));
    const logged = [console.warn, console.error].flatMap((f) =>
      vi.mocked(f).mock.calls.map((c) => JSON.stringify(c)),
    );
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join("")).not.toContain(secret);
    const found = await rows();
    expect(found).toHaveLength(2);
    expect(JSON.stringify(found)).not.toContain(secret);
    expect(found.every((r) => r.inputHash === null)).toBe(true);
  });
});

describe("every column of the row", () => {
  const APPROVAL = "99999999-9999-4999-8999-999999999999";
  const TRACE = "a".repeat(32);
  const idInput = z.object({ id: z.string().optional(), name: z.string() });
  const base = (over: Partial<Capability>) =>
    createContactDef({
      input: idInput,
      handler: async () => ({ id: U1 }),
      ...over,
    });
  const user = (c: { principal: { userId?: string | null } }) =>
    c.principal.userId;

  type Case = [
    string,
    Partial<Capability>,
    Record<string, unknown>,
    object,
    Record<string, unknown>,
  ];
  const cases: Case[] = [
    [
      "create from the web",
      {},
      { traceId: TRACE, approvalId: APPROVAL },
      { name: "A" },
      {
        entityId: U1,
        channel: "web",
        actorKind: "user",
        mcpClientId: null,
        traceId: TRACE,
        approvalId: APPROVAL,
        idempotencyKey: null,
      },
    ],
    [
      "update: the input id wins over the output",
      { operation: "update" },
      {},
      { id: U2, name: "A" },
      { entityId: U2, channel: "web", actorKind: "user" },
    ],
    [
      "update with no input id: the output id is not used",
      { operation: "update" },
      {},
      { name: "A" },
      { entityId: null, channel: "web", actorKind: "user" },
    ],
    [
      "mcp actor",
      {},
      {
        channel: "mcp",
        actor: { kind: "mcp_client", clientId: "client-1" },
        idempotencyKey: "mcp:c1:call_1",
      },
      { name: "A" },
      {
        entityId: U1,
        channel: "mcp",
        actorKind: "mcp_client",
        mcpClientId: "client-1",
        idempotencyKey: "mcp:c1:call_1",
      },
    ],
    [
      "a key of 256 characters is not stored",
      {},
      {
        channel: "agent",
        actor: { kind: "agent", threadId: null },
        idempotencyKey: "k".repeat(256),
      },
      { name: "A" },
      { channel: "agent", actorKind: "agent", idempotencyKey: null },
    ],
  ];
  it.each(cases)("%s", async (_n, def, over, input, expected) => {
    const ctx = { ...ctxFor(db, over as never), ...over } as ReturnType<
      typeof ctxFor
    >;
    await executorFor(base(def))("create_contact", input, ctx);
    const [row, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      orgId: ORG,
      userId: user(ctx),
      capability: "create_contact",
      entity: "contact",
      outcome: "ok",
      mcpClientId: null,
      approvalId: null,
      traceId: null,
      idempotencyKey: null,
      ...expected,
    });
    expect(row?.occurredAt).toBeInstanceOf(Date);
  });

  it("stores an entity id only when it is short and plain", async () => {
    const ids = ["typed text with spaces", "a\u0000b", "x".repeat(65)];
    for (const id of ids) {
      const execute = executorFor(base({ operation: "update" }));
      const r = await execute("create_contact", { id, name: "A" }, ctxFor(db));
      expect(r.ok).toBe(true);
    }
    const found = await rows();
    expect(found).toHaveLength(3);
    expect(found.every((r) => r.entityId === null)).toBe(true);
  });

  it("gives the second row of a failed hook the record id", async () => {
    const execute = executorFor(
      base({
        handler: async (ctx: HandlerContext) => {
          ctx.afterCommit(
            throwing(new CapabilityError("external_failed", "x")),
          );
          return { id: U1 };
        },
      }),
    );
    await execute("create_contact", { name: "A" }, ctxFor(db));
    const found = await rows();
    expect(found).toHaveLength(2);
    expect(found.map((r) => r.entityId)).toEqual([U1, U1]);
  });
});

describe("audit logging", () => {
  it("logs the error name and SQLSTATE of a refusal row that failed", async () => {
    await db.execute(sql`create or replace function fail_all() returns trigger as $$
      begin raise exception 'no rows'; end $$ language plpgsql`);
    await db.execute(
      sql`create trigger fail_all before insert on audit_event for each row execute function fail_all()`,
    );
    try {
      const execute = executorFor(createContactDef());
      await execute("create_contact", { name: "" }, ctxFor(db));
      const line = vi
        .mocked(console.error)
        .mock.calls.map((c) => String(c[0]))
        .find((l) => l.includes("capability.audit_failed"));
      expect(line).toContain("errorName");
      expect(line).toContain('"sqlState":"P0001"');
    } finally {
      await db.execute(sql`drop trigger fail_all on audit_event`);
    }
  });

  it("logs no audit_failed line for a refused nested command", async () => {
    const child = createContactDef({ name: "create_other" });
    const parent = createContactDef({
      handler: async (ctx) => {
        await execute("create_other", { name: "n" }, ctx);
        return { id: "p" };
      },
    });
    const execute = executorFor(parent, child);
    await execute("create_contact", { name: "A" }, ctxFor(db));
    const lines = [console.warn, console.error].flatMap((f) =>
      vi.mocked(f).mock.calls.map((c) => String(c[0])),
    );
    expect(lines.some((l) => l.includes("audit_failed"))).toBe(false);
    expect(lines.some((l) => l.includes("nested_command"))).toBe(true);
  });
});
