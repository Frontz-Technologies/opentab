import {
  afterAll,
  afterEach,
  beforeAll,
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
import { contacts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { CapabilityError, defineCapability } from "@/lib/capabilities";
import { enqueueMailboxPoll } from "@/lib/jobs";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  contactCount,
  createContactDef,
  ctxFor,
  executorFor,
  ORG,
  setupDb,
} from "../helpers/capability-fixtures";

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

describe("input", () => {
  it("returns field issues for bad input and runs no handler", async () => {
    const handler = vi.fn();
    const execute = executorFor(createContactDef({ handler }));
    const result = await execute("create_contact", { name: "" }, ctxFor(db));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input", issues: [{ path: "name" }] },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("treats a missing input as an empty object", async () => {
    const execute = executorFor(createContactDef());
    const result = await execute("create_contact", undefined, ctxFor(db));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });

  it("refuses when isAvailable is false", async () => {
    const execute = executorFor(createContactDef({ isAvailable: () => false }));
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
});

describe("errors", () => {
  it("rolls back a command whose handler throws a CapabilityError", async () => {
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "x" });
          throw new CapabilityError("conflict", "Already exists");
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toEqual({
      ok: false,
      error: { code: "conflict", message: "Already exists" },
    });
    expect(await contactCount(db)).toBe(before);
  });

  it("hides the detail of an unexpected error and logs it", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({
        handler: async () => {
          throw new Error("select * from contacts where org_id = '1111'");
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(JSON.stringify(result)).not.toContain("select");
    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("capability.internal");
    spy.mockRestore();
  });

  it("returns internal when the output breaks its schema", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({ handler: async () => ({ id: 5 }) }),
    );
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(await contactCount(db)).toBe(before);
    spy.mockRestore();
  });
});

describe("after commit", () => {
  it("runs hooks in order after the commit", async () => {
    const order: string[] = [];
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(() => order.push("a"));
          ctx.afterCommit(async () => void order.push("b"));
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(order).toEqual(["a", "b"]);
  });

  it("returns a hook's CapabilityError and still runs the later hooks", async () => {
    const later = vi.fn();
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "kept" });
          ctx.afterCommit(() => {
            throw new CapabilityError("external_failed", "Queue is down");
          });
          ctx.afterCommit(later);
          return { id: "x" };
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "external_failed" },
    });
    expect(later).toHaveBeenCalledOnce();
    expect(await contactCount(db)).toBe(before + 1);
  });

  it("is ok when an optional hook fails, and logs it", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({
        handler: async (ctx) => {
          ctx.afterCommit(
            () => {
              throw new CapabilityError("external_failed", "boom");
            },
            { optional: true },
          );
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toEqual({ ok: true, data: { id: "x" } });
    expect(String(spy.mock.calls[0]?.[0])).toContain(
      "capability.after_commit_failed",
    );
    spy.mockRestore();
  });
});

describe("after commit, with the job queue gone", () => {
  afterEach(() => vi.unstubAllEnvs());

  // The real `enqueue`: nothing listens on port 1, and "" is a missing config.
  it.each([
    ["Redis is down", "redis://127.0.0.1:1"],
    ["REDIS_URL is missing", ""],
  ])(
    "answers unavailable when %s, and keeps the write",
    async (_, url) => {
      vi.stubEnv("REDIS_URL", url);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const execute = executorFor(
        createContactDef({
          handler: async (ctx) => {
            await ctx.db
              .insert(contacts)
              .values({ orgId: ctx.principal.orgId, displayName: "queued" });
            ctx.afterCommit(() => enqueueMailboxPoll(ctx.principal.orgId, "a"));
            return { id: "x" };
          },
        }),
      );
      const before = await contactCount(db);
      const result = await execute("create_contact", { name: "A" }, ctxFor(db));
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "unavailable",
          issues: [{ path: "reason", message: "unavailable" }],
        },
      });
      expect(await contactCount(db)).toBe(before + 1);
      error.mockRestore();
      warn.mockRestore();
    },
    15_000,
  );
});

describe("output size", () => {
  const big = (bytes: number) =>
    defineCapability({
      name: "get_blob",
      entity: "contact",
      operation: "act",
      action: "blob",
      target: "entity",
      effect: "read",
      title: "t",
      description: "d",
      input: z.object({}),
      output: z.object({ text: z.string() }),
      risk: "R0",
      permission: "books.read",
      surfaces: ["web", "agent", "mcp"],
      // JSON adds 11 bytes: {"text":""}
      handler: async () => ({ text: "a".repeat(bytes - 11) }),
    });

  it("allows 32 KiB for an agent and refuses one byte more", async () => {
    const ok = await executorFor(big(32 * 1024))(
      "get_blob",
      {},
      ctxFor(db, { channel: "agent" }),
    );
    expect(ok.ok).toBe(true);
    const over = await executorFor(big(32 * 1024 + 1))(
      "get_blob",
      {},
      ctxFor(db, { channel: "agent" }),
    );
    expect(over).toMatchObject({
      ok: false,
      error: { code: "output_too_large" },
    });
  });

  it("does not limit the web channel", async () => {
    const result = await executorFor(big(32 * 1024 + 1))(
      "get_blob",
      {},
      ctxFor(db),
    );
    expect(result.ok).toBe(true);
  });
});

describe("failure logging", () => {
  const cases: [string, () => Promise<unknown>][] = [
    [
      "forbidden",
      () =>
        executorFor(createContactDef())(
          "create_contact",
          { name: "A" },
          ctxFor(db, { role: "accountant" }),
        ),
    ],
    [
      "invalid_input",
      () => executorFor(createContactDef())("create_contact", {}, ctxFor(db)),
    ],
    ["invalid_input", () => executorFor()("nope", {}, ctxFor(db))],
    [
      "unavailable",
      () =>
        executorFor(createContactDef({ surfaces: ["web"] }))(
          "create_contact",
          { name: "A" },
          ctxFor(db, { channel: "agent" }),
        ),
    ],
    [
      "dry_run_unsupported",
      () =>
        executorFor(createContactDef({ dryRun: false }))(
          "create_contact",
          { name: "A" },
          ctxFor(db),
          { dryRun: true },
        ),
    ],
    [
      "conflict",
      () =>
        executorFor(
          createContactDef({
            handler: async () => {
              throw new CapabilityError("conflict", "Already exists");
            },
          }),
        )("create_contact", { name: "A" }, ctxFor(db)),
    ],
    [
      "internal",
      () =>
        executorFor(
          createContactDef({
            handler: async () => {
              throw new Error("boom");
            },
          }),
        )("create_contact", { name: "A" }, ctxFor(db)),
    ],
  ];

  it.each(cases)("logs one line for %s", async (code, run) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await run();
    expect(result).toMatchObject({ ok: false, error: { code } });
    const lines = [...warn.mock.calls, ...error.mock.calls].map((c) =>
      String(c[0]),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`capability.${code}`);
    warn.mockRestore();
    error.mockRestore();
  });
});

describe("success logging", () => {
  const readDef = () =>
    createContactDef({
      name: "list_things",
      effect: "read",
      permission: "books.read" as never,
      handler: async () => ({ id: "x" }),
    });

  const successLines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.includes("capability succeeded"));

  it.each([["agent"], ["mcp"]] as const)(
    "logs one line on channel %s",
    async (channel) => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const result = await executorFor(readDef())(
        "list_things",
        { name: "A" },
        ctxFor(db, { channel }),
      );
      expect(result).toEqual({ ok: true, data: { id: "x" } });
      const lines = successLines(log);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("list_things");
      expect(lines[0]).toContain(ORG);
      expect(lines[0]).toContain("durationMs");
      expect(lines[0]).toContain("bytes");
      log.mockRestore();
    },
  );

  it("logs no success line on the web channel", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await executorFor(readDef())(
      "list_things",
      { name: "A" },
      ctxFor(db, { channel: "web" }),
    );
    expect(result.ok).toBe(true);
    expect(successLines(log)).toHaveLength(0);
    log.mockRestore();
  });

  it("logs no success line for a failing run", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await executorFor(createContactDef())(
      "create_contact",
      {},
      ctxFor(db, { channel: "agent" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(successLines(log)).toHaveLength(0);
    log.mockRestore();
  });
});

describe("order of checks", () => {
  it("refuses a nested command as internal before it looks at the surface", async () => {
    let nested: unknown;
    const execute = executorFor(
      createContactDef({ name: "agent_only", surfaces: ["agent"] }),
      createContactDef({
        handler: async (ctx) => {
          nested = await execute("agent_only", { name: "A" }, ctx);
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(nested).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(result).toEqual({ ok: true, data: { id: "x" } });
  });

  it("parses the input once, also for a command with prepare", async () => {
    let parses = 0;
    const counted = z.object({ name: z.string() }).refine(() => ++parses > 0);
    const execute = executorFor(
      createContactDef({
        input: counted,
        isAvailable: () => true,
        prepare: async () => ({}),
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(parses).toBe(1);
  });

  it.each([
    ["without prepare", {}],
    ["with prepare", { prepare: async () => ({}) }],
  ])(
    "opens only the refusal's audit transaction and checks no availability for bad input %s",
    async (_label, extra) => {
      const isAvailable = vi.fn(() => true);
      const transaction = vi.spyOn(db, "transaction");
      const execute = executorFor(createContactDef({ isAvailable, ...extra }));
      const result = await execute("create_contact", {}, ctxFor(db));
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
      expect(isAvailable).not.toHaveBeenCalled();
      expect(transaction).toHaveBeenCalledTimes(1);
      transaction.mockRestore();
    },
  );

  it("gives invalid_input for bad input on a switched-off capability", async () => {
    const execute = executorFor(createContactDef({ isAvailable: () => false }));
    const result = await execute("create_contact", {}, ctxFor(db));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });

  it("refuses the permission before it parses the input", async () => {
    let parses = 0;
    const counted = z.object({ name: z.string() }).refine(() => ++parses > 0);
    const execute = executorFor(createContactDef({ input: counted }));
    const result = await execute(
      "create_contact",
      {},
      ctxFor(db, { role: "accountant" }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(parses).toBe(0);
  });

  it.each([
    ["without prepare", {}],
    ["with prepare", { prepare: async () => ({}) }],
  ])(
    "gives internal, not a rejection, for an input schema that throws %s",
    async (_label, extra) => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const throwing = z.object({ name: z.string() }).refine(() => {
        throw new Error("boom");
      });
      const execute = executorFor(
        createContactDef({ input: throwing, ...extra }),
      );
      const result = await execute("create_contact", { name: "A" }, ctxFor(db));
      expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
      expect(String(spy.mock.calls[0]?.[0])).toContain("capability.internal");
      spy.mockRestore();
    },
  );

  it("hands the parsed input, with its defaults, to prepare and the handler", async () => {
    const seen: unknown[] = [];
    const execute = executorFor(
      createContactDef({
        input: z.object({
          name: z.string(),
          tag: z
            .string()
            .default("d")
            .transform((t) => t.toUpperCase()),
        }),
        prepare: async (input) => void seen.push(input),
        handler: async (_ctx, input) => {
          seen.push(input);
          return { id: "x" };
        },
      }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result.ok).toBe(true);
    expect(seen).toEqual([
      { name: "A", tag: "D" },
      { name: "A", tag: "D" },
    ]);
  });

  it("gives invalid_input for bad input on an unsupported preview with prepare", async () => {
    const prepare = vi.fn(async () => ({}));
    const execute = executorFor(createContactDef({ dryRun: false, prepare }));
    const result = await execute("create_contact", {}, ctxFor(db), {
      dryRun: true,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(prepare).not.toHaveBeenCalled();
  });

  it("refuses a preview that is not supported before any availability check", async () => {
    const isAvailable = vi.fn(() => false);
    const transaction = vi.spyOn(db, "transaction");
    const execute = executorFor(
      createContactDef({ dryRun: false, isAvailable }),
    );
    const result = await execute("create_contact", { name: "A" }, ctxFor(db), {
      dryRun: true,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "dry_run_unsupported" },
    });
    expect(isAvailable).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    transaction.mockRestore();
  });
});

describe("availability", () => {
  it.each([
    ["without prepare", {}, "unavailable"],
    ["with prepare", { prepare: async () => ({}) }, "internal"],
  ])("keeps nothing a refused check wrote, %s", async (_label, extra, code) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({
        ...extra,
        isAvailable: async (ctx) => {
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "x" });
          return false;
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(await contactCount(db)).toBe(before);
    spy.mockRestore();
  });

  it("fails the command when a nested query's check swallows an SQL error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = executorFor(
      createContactDef({
        name: "swallowing_read",
        effect: "read",
        permission: "books.read" as never,
        isAvailable: async (ctx) => {
          try {
            await ctx.db.execute(sql`select * from no_such_table`);
          } catch {
            // swallowed on purpose
          }
          return false;
        },
      }),
      createContactDef({
        handler: async (ctx) => {
          await execute("swallowing_read", { name: "A" }, ctx);
          await ctx.db
            .insert(contacts)
            .values({ orgId: ctx.principal.orgId, displayName: "after" });
          return { id: "x" };
        },
      }),
    );
    const before = await contactCount(db);
    const result = await execute("create_contact", { name: "A" }, ctxFor(db));
    spy.mockRestore();
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(await contactCount(db)).toBe(before);
  });
});
