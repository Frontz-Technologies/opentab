// Keys of commands: replay, mismatch, the key rule per channel, hooks.
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { auditEvents, contacts, idempotencyKeys } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { Capability } from "@/lib/capabilities";
import { CapabilityError } from "@/lib/capabilities/core/errors";
import { claim } from "@/lib/capabilities/core/idempotency";
import {
  approved,
  contactCount,
  createContactDef,
  ctxFor,
  executorFor,
  ORG,
  setupDb,
  USER,
} from "../helpers/capability-fixtures";

import { revalidatePath } from "next/cache";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let db: Db;
let teardown: () => Promise<void>;
let runs: number;

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret";
});
beforeEach(async () => {
  runs = 0;
  vi.mocked(revalidatePath).mockClear();
  ({ db, teardown } = await setupDb());
});
afterEach(() => teardown());

const agent = (
  key: string | null,
  input: unknown = { name: "A" },
  name = "create_contact",
) =>
  approved(
    db,
    name,
    ctxFor(db, { channel: "agent", idempotencyKey: key }),
    input,
  );
const codeOf = (r: { ok: boolean; error?: { code: string } }) => r.error?.code;
const audits = async () => (await db.select().from(auditEvents)).length;

/** A create_contact that counts its runs and registers the given hooks. */
function counting(
  hooks: ((ctxKey: never) => unknown)[] = [],
  over: Partial<Capability> = {},
) {
  return createContactDef({
    handler: async (ctx, input) => {
      runs += 1;
      const [row] = await ctx.db
        .insert(contacts)
        .values({
          orgId: ctx.principal.orgId,
          displayName: (input as { name: string }).name,
        })
        .returning({ id: contacts.id });
      for (const hook of hooks) ctx.afterCommit(hook as never);
      return { id: row.id };
    },
    ...over,
  });
}

describe("replay", () => {
  it("returns the first answer, runs nothing again, audits once and refreshes", async () => {
    const execute = executorFor(
      counting([], { revalidate: () => ["/contacts"] }),
    );
    const first = await execute(
      "create_contact",
      { name: "A" },
      await agent("k1"),
    );
    const second = await execute(
      "create_contact",
      { name: "A" },
      await agent("k1"),
    );
    expect(first).toMatchObject({ ok: true });
    expect(second).toEqual({ ...first, replayed: true });
    // The first answer may never have arrived, so the screens refresh again.
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([
      ["/contacts"],
      ["/contacts"],
    ]);
    expect(runs).toBe(1);
    expect(await contactCount(db)).toBe(1);
    expect(await audits()).toBe(1);
  });

  it("refreshes a replay answered before `prepare` too", async () => {
    const execute = executorFor(
      counting([], {
        revalidate: () => ["/contacts"],
        prepare: async () => null,
      }),
    );
    for (let call = 0; call < 2; call += 1) {
      await execute("create_contact", { name: "A" }, await agent("k1"));
    }
    expect(revalidatePath).toHaveBeenCalledTimes(2);
    expect(runs).toBe(1);
  });

  it("gives forbidden, not the stored answer, to a user who lost the permission", async () => {
    const execute = executorFor(counting());
    await execute("create_contact", { name: "A" }, await agent("k1"));
    const again = await execute(
      "create_contact",
      { name: "A" },
      ctxFor(db, {
        channel: "agent",
        role: "accountant",
        idempotencyKey: "k1",
      }),
    );
    expect(codeOf(again as never)).toBe("forbidden");
  });

  it("does not call prepare for a replay or a mismatch", async () => {
    let prepared = 0;
    const execute = executorFor(
      counting([], {
        prepare: async () => {
          prepared += 1;
        },
      }),
    );
    await execute("create_contact", { name: "A" }, await agent("k1"));
    const replay = await execute(
      "create_contact",
      { name: "A" },
      await agent("k1"),
    );
    const mismatch = await execute(
      "create_contact",
      { name: "B" },
      await agent("k1"),
    );
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(codeOf(mismatch as never)).toBe("idempotency_mismatch");
    expect(prepared).toBe(1);
    expect(runs).toBe(1);
  });
});

describe("mismatch", () => {
  it("refuses other input and writes only the audit row", async () => {
    const execute = executorFor(counting());
    await execute("create_contact", { name: "A" }, await agent("k1"));
    const other = await execute(
      "create_contact",
      { name: "B" },
      await agent("k1"),
    );
    expect(codeOf(other as never)).toBe("idempotency_mismatch");
    expect(await contactCount(db)).toBe(1);
    expect(await audits()).toBe(2);
  });

  it("refuses another capability", async () => {
    const execute = executorFor(
      counting(),
      counting([], { name: "create_contact_b" }),
    );
    await execute("create_contact", { name: "A" }, await agent("k1"));
    const other = await execute(
      "create_contact_b",
      { name: "A" },
      await agent("k1", undefined, "create_contact_b"),
    );
    expect(codeOf(other as never)).toBe("idempotency_mismatch");
  });

  it("refuses another secret, and the stored hash exists for a secret input", async () => {
    const execute = executorFor(
      counting([], {
        name: "create_contact",
        secretInput: true,
        input: z.object({ name: z.string() }),
      }),
    );
    await execute(
      "create_contact",
      { name: "one" },
      await agent("k1", { name: "one" }),
    );
    const other = await execute(
      "create_contact",
      { name: "two" },
      await agent("k1"),
    );
    expect(codeOf(other as never)).toBe("idempotency_mismatch");
    const [key] = await db.select().from(idempotencyKeys);
    expect(key.inputHash).toHaveLength(64);
    const [audit] = await db.select().from(auditEvents);
    expect(audit.inputHash).toBeNull();
  });

  it("refuses the same call after ENCRYPTION_KEY changed", async () => {
    const execute = executorFor(counting());
    await execute("create_contact", { name: "A" }, await agent("k1"));
    const key = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = "cd".repeat(32);
    try {
      const again = await execute(
        "create_contact",
        { name: "A" },
        await agent("k1"),
      );
      expect(codeOf(again as never)).toBe("idempotency_mismatch");
      expect(runs).toBe(1);
    } finally {
      process.env.ENCRYPTION_KEY = key;
    }
  });

  it("is conflict when the claim finds no row after a conflict", async () => {
    const id = {
      orgId: ORG,
      userId: USER,
      key: "gone",
      capability: "x",
      inputHash: "h",
    };
    const racing = {
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => ({ returning: async () => [] }),
        }),
      }),
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [] }) }),
      }),
    } as unknown as Db;
    await expect(claim(racing, id)).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("the key rule", () => {
  it("needs a key on agent and MCP and none on web", async () => {
    const execute = executorFor(counting());
    for (const channel of ["agent", "mcp"] as const) {
      const r = await execute(
        "create_contact",
        { name: "A" },
        await approved(
          db,
          "create_contact",
          ctxFor(db, { channel, idempotencyKey: null }),
        ),
      );
      expect(codeOf(r as never)).toBe("invalid_input");
    }
    expect(runs).toBe(0);
    const web = ctxFor(db);
    await execute("create_contact", { name: "A" }, web);
    await execute("create_contact", { name: "A" }, web);
    expect(runs).toBe(2);
    expect(await db.select().from(idempotencyKeys)).toEqual([]);
  });

  it.each([
    ["a".repeat(255), true],
    ["a".repeat(256), false],
    ["", false],
    ["a b", false],
  ])("key %j works: %s", async (key, works) => {
    const execute = executorFor(counting());
    const r = await execute("create_contact", { name: "A" }, await agent(key));
    expect(r.ok).toBe(works);
    if (!works) {
      expect(codeOf(r as never)).toBe("invalid_input");
      expect(runs).toBe(0);
      const rows = await db.select().from(auditEvents);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        outcome: "invalid_input",
        idempotencyKey: null,
      });
    }
  });

  it("lets a dry run ignore keys: none needed, none stored, no stored answer", async () => {
    const execute = executorFor(counting());
    await execute("create_contact", { name: "A" }, await agent("k1"));
    const preview = await execute(
      "create_contact",
      { name: "A" },
      await agent("k1"),
      {
        dryRun: true,
      },
    );
    expect(preview).toMatchObject({ ok: true, dryRun: true });
    expect(preview).not.toHaveProperty("replayed");
    const none = await execute(
      "create_contact",
      { name: "A" },
      await agent(null),
      {
        dryRun: true,
      },
    );
    expect(none).toMatchObject({ ok: true, dryRun: true });
    expect(await db.select().from(idempotencyKeys)).toHaveLength(1);
  });
});

describe("hooks", () => {
  it("gives conflict while hooks run, then replays", async () => {
    const ctx = await agent("k1");
    let during: unknown;
    let midKey: { completedAt: Date | null } | undefined;
    const execute = executorFor(
      counting([
        async () => {
          during = await execute("create_contact", { name: "A" }, ctx);
          [midKey] = await db.select().from(idempotencyKeys);
        },
      ]),
    );
    await execute("create_contact", { name: "A" }, ctx);
    expect(codeOf(during as never)).toBe("conflict");
    expect(midKey?.completedAt).toBeNull();
    const [done] = await db.select().from(idempotencyKeys);
    expect(done.completedAt).not.toBeNull();
    expect(await execute("create_contact", { name: "A" }, ctx)).toMatchObject({
      ok: true,
      replayed: true,
    });
    expect(runs).toBe(1);
  });

  it("stores a hook failure: the retry gets it, the key stays, two audit rows", async () => {
    const execute = executorFor(
      counting([
        async () => {
          throw new CapabilityError("external_failed", "Mail is down.");
        },
      ]),
    );
    const first = await execute(
      "create_contact",
      { name: "A" },
      await agent("k1"),
    );
    const retry = await execute(
      "create_contact",
      { name: "A" },
      await agent("k1"),
    );
    expect(codeOf(first as never)).toBe("external_failed");
    expect(retry).toEqual({ ...first, replayed: true });
    const message = (first as { error: { message: string } }).error.message;
    expect(message).toContain("saved");
    expect(message).toMatch(/contact [0-9a-f-]{36}/);
    expect(runs).toBe(1);
    expect(await contactCount(db)).toBe(1);
    const rows = await db.select().from(auditEvents);
    expect(rows.map((r) => r.outcome).sort()).toEqual([
      "external_failed",
      "ok",
    ]);
    const [key] = await db
      .select()
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.key, "k1"));
    expect(key.response).toMatchObject({ ok: false });
  });

  it("stores an unexpected hook failure as unavailable, never as ok", async () => {
    const execute = executorFor(
      counting([
        async () => {
          throw new Error("boom");
        },
      ]),
    );
    const first = await execute(
      "create_contact",
      { name: "A" },
      await agent("k1"),
    );
    expect(codeOf(first as never)).toBe("unavailable");
    expect(JSON.stringify(first)).not.toContain("boom");
    expect(
      await execute("create_contact", { name: "A" }, await agent("k1")),
    ).toEqual({ ...first, replayed: true });
    const rows = await db.select().from(auditEvents);
    expect(rows.map((r) => r.outcome).sort()).toEqual(["ok", "unavailable"]);
  });
});
