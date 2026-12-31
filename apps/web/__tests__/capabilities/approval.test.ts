import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@opentab/db";
import {
  auditEvents,
  organisations,
  proposals,
  users,
} from "@opentab/db/schema";
import { CapabilityError } from "@/lib/capabilities/core/errors";
import { claimProposal } from "@/lib/capabilities/core/approval";
import {
  approved,
  contactCount,
  USER,
  createContactDef,
  ctxFor,
  executorFor,
  ORG,
  setupDb,
} from "../helpers/capability-fixtures";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let db: Db;
let teardown: () => Promise<void>;

beforeEach(async () => {
  ({ db, teardown } = await setupDb());
});
afterEach(() => teardown());

const input = { name: "A" };
const agent = (key = "k1") =>
  ctxFor(db, { channel: "agent", idempotencyKey: key });
const stateOf = async (id: string) =>
  (await db.select().from(proposals).where(eq(proposals.id, id)))[0];
const codeOf = (r: { ok: boolean; error?: { code: string } }) => r.error?.code;

describe("an agent or MCP write needs an approval", () => {
  it.each(["agent", "mcp"] as const)(
    "%s without one: forbidden, nothing written, one refusal row",
    async (channel) => {
      const execute = executorFor(createContactDef());
      const r = await execute(
        "create_contact",
        input,
        ctxFor(db, { channel, idempotencyKey: "k1" }),
      );
      expect(codeOf(r as never)).toBe("forbidden");
      expect(await contactCount(db)).toBe(0);
      const rows = await db.select().from(auditEvents);
      expect(rows.map((a) => a.outcome)).toEqual(["forbidden"]);
    },
  );

  it("a write that cannot show its diff is refused", async () => {
    const ctx = await approved(db, "create_contact", agent(), input);
    const execute = executorFor(createContactDef({ facts: undefined }));
    const r = await execute("create_contact", input, ctx);
    expect(codeOf(r as never)).toBe("forbidden");
    expect(await contactCount(db)).toBe(0);
  });

  it("an approval id without its revision is no approval", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent(), input);
    const r = await execute("create_contact", input, {
      ...ctx,
      approvalRevision: null,
    });
    expect(codeOf(r as never)).toBe("forbidden");
    expect(await contactCount(db)).toBe(0);
  });

  it("a dry run, the web and a job need none", async () => {
    const execute = executorFor(
      createContactDef({ surfaces: ["web", "agent", "job"] }),
    );
    const dry = await execute("create_contact", input, agent(), {
      dryRun: true,
    });
    expect(dry).toMatchObject({ ok: true, dryRun: true });
    expect((await execute("create_contact", input, ctxFor(db))).ok).toBe(true);
    const job = ctxFor(db, { channel: "job", idempotencyKey: null });
    expect((await execute("create_contact", input, job)).ok).toBe(true);
    expect(await contactCount(db)).toBe(2);
  });
});

describe("a channel runs only with its own kind of actor", () => {
  const actors = {
    user: { kind: "user" },
    agent: { kind: "agent", threadId: null },
    mcp_client: { kind: "mcp_client", clientId: "client-1" },
    system: { kind: "system", job: "test" },
  } as const;
  const own = {
    web: "user",
    agent: "agent",
    mcp: "mcp_client",
    job: "system",
  } as const;
  const wrong = (["web", "agent", "mcp", "job"] as const).flatMap((channel) =>
    (Object.keys(actors) as (keyof typeof actors)[])
      .filter((kind) => kind !== own[channel])
      .flatMap((kind) =>
        (["R2", "R3"] as const).map((risk) => [channel, kind, risk] as const),
      ),
  );

  it.each(wrong)(
    "%s with a %s actor, %s: forbidden",
    async (channel, kind, risk) => {
      const execute = executorFor(
        createContactDef({
          risk,
          surfaces: ["web", "agent", "mcp", "job"],
        }),
      );
      const ctx = ctxFor(db, { channel, actor: actors[kind] });
      const r = await execute("create_contact", input, ctx);
      expect(codeOf(r as never)).toBe("forbidden");
      expect(await contactCount(db)).toBe(0);
    },
  );

  it("an approval by anything but user or auto is no approval", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent(), input);
    for (const approvalBy of [undefined, "admin", ""]) {
      const r = await execute("create_contact", input, {
        ...ctx,
        approvalBy,
      } as never);
      expect(codeOf(r as never)).toBe("forbidden");
    }
    expect(await contactCount(db)).toBe(0);
  });

  it("an approval revision that is not a number is no approval", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent(), input);
    const r = await execute("create_contact", input, {
      ...ctx,
      approvalRevision: undefined,
    } as never);
    expect(codeOf(r as never)).toBe("forbidden");
    expect(await contactCount(db)).toBe(0);
  });
});

describe("the proposal is claimed in the command's transaction", () => {
  it("marks it done with who decided, and the audit row names it", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent(), input);
    expect((await execute("create_contact", input, ctx)).ok).toBe(true);
    const row = await stateOf(ctx.approvalId!);
    expect(row).toMatchObject({ status: "done", decidedBy: "user" });
    expect(row.decidedAt).toBeInstanceOf(Date);
    const [audit] = await db.select().from(auditEvents);
    expect(audit).toMatchObject({ outcome: "ok", approvalId: ctx.approvalId });
  });

  it("gives back the diff the user saw", async () => {
    const ctx = await approved(db, "create_contact", agent(), input, {
      diff: { name: [null, "A"] },
    });
    const claimed = await claimProposal(db, createContactDef(), ctx, input);
    expect(claimed).toEqual({ diff: { name: [null, "A"] } });
  });

  it("a stored diff that differs from the approved one: conflict, nothing written", async () => {
    const ctx = await approved(db, "create_contact", agent(), input, {
      diff: { name: { before: null, after: "A" } },
    });
    const r = await executorFor(createContactDef())(
      "create_contact",
      input,
      ctx,
    );
    expect(codeOf(r as never)).toBe("conflict");
    expect(await contactCount(db)).toBe(0);
    expect((await stateOf(ctx.approvalId!)).status).toBe("pending");
  });

  it("a claim clears the error of an earlier failed try", async () => {
    const ctx = await approved(db, "create_contact", agent(), input, {
      error: "The earlier try failed.",
    });
    const r = await executorFor(createContactDef())(
      "create_contact",
      input,
      ctx,
    );
    expect(r.ok).toBe(true);
    expect((await stateOf(ctx.approvalId!)).error).toBeNull();
  });

  it("runs once: the same proposal with a new key is a conflict", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent("k1"), input);
    await execute("create_contact", input, ctx);
    const again = await execute("create_contact", input, {
      ...ctx,
      idempotencyKey: "k2",
    });
    expect(codeOf(again as never)).toBe("conflict");
    expect(await contactCount(db)).toBe(1);
  });

  it("a handler that fails leaves the proposal pending", async () => {
    const execute = executorFor(
      createContactDef({
        handler: async () => {
          throw new CapabilityError("not_found", "Gone.");
        },
      }),
    );
    const ctx = await approved(db, "create_contact", agent(), input);
    const r = await execute("create_contact", input, ctx);
    expect(codeOf(r as never)).toBe("not_found");
    expect((await stateOf(ctx.approvalId!)).status).toBe("pending");
  });

  it("a replay of the key does not need the proposal again", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent(), input);
    await execute("create_contact", input, ctx);
    const replay = await execute("create_contact", input, ctx);
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(await contactCount(db)).toBe(1);
  });

  const OTHER = "55555555-5555-4555-8555-555555555555";
  it.each([
    ["another user", (id: string) => ({ userId: OTHER, id })],
    ["another revision", (id: string) => ({ revision: 2, id })],
    ["another capability", (id: string) => ({ capability: "other", id })],
    [
      "another channel",
      (id: string) => ({
        channel: "mcp",
        actorKind: "mcp_client",
        mcpClientId: "client-1",
        id,
      }),
    ],
    [
      "an expired one",
      (id: string) => ({ expiresAt: new Date(Date.now() - 1000), id }),
    ],
    [
      "a decided one",
      (id: string) => ({ status: "rejected", decidedAt: new Date(), id }),
    ],
  ])("%s: conflict, nothing written", async (_n, change) => {
    await db
      .insert(users)
      .values({ id: OTHER, email: "other@example.test", name: "Other" });
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent(), input);
    const { id, ...set } = change(ctx.approvalId!);
    await db.update(proposals).set(set).where(eq(proposals.id, id));
    const r = await execute("create_contact", input, ctx);
    expect(codeOf(r as never)).toBe("conflict");
    expect(await contactCount(db)).toBe(0);
  });

  it("another organisation's proposal is not found by the claim", async () => {
    const orgB = "66666666-6666-4666-8666-666666666666";
    await db
      .insert(organisations)
      .values(
        testOrg({ id: orgB, name: "B", slug: "b", defaultCurrency: "EUR" }),
      );
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent(), input);
    const r = await execute("create_contact", input, {
      ...ctx,
      principal: { ...ctx.principal, orgId: orgB },
    });
    expect(codeOf(r as never)).toBe("conflict");
    expect(await contactCount(db)).toBe(0);
    expect((await stateOf(ctx.approvalId!)).status).toBe("pending");
  });
});

describe("prepare runs only for a proposal that is open", () => {
  const prepared = () => {
    const prepare = vi.fn(async () => ({}));
    return { prepare, def: createContactDef({ prepare } as never) };
  };

  it("runs once for a pending one", async () => {
    const { prepare, def } = prepared();
    const ctx = await approved(db, "create_contact", agent(), input);
    const r = await executorFor(def)("create_contact", input, ctx);
    expect(r.ok).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a rejected one", { status: "rejected", decidedAt: new Date() }],
    ["a done one", { status: "done", decidedAt: new Date() }],
    ["an expired one", { expiresAt: new Date(Date.now() - 1000) }],
    ["another revision", { revision: 2 }],
    ["another capability", { capability: "other" }],
  ])("%s: conflict, prepare never runs", async (_n, change) => {
    const { prepare, def } = prepared();
    const ctx = await approved(db, "create_contact", agent(), input);
    await db
      .update(proposals)
      .set(change)
      .where(eq(proposals.id, ctx.approvalId!));
    const r = await executorFor(def)("create_contact", input, ctx);
    expect(codeOf(r as never)).toBe("conflict");
    expect(prepare).not.toHaveBeenCalled();
    expect(await contactCount(db)).toBe(0);
  });
});

describe("prepare is not reached for another input or an Auto R2", () => {
  it("another input and Auto on R2: prepare never runs", async () => {
    const prepare = vi.fn(async () => ({}));
    const other = await approved(db, "create_contact", agent(), input);
    const e1 = await executorFor(createContactDef({ prepare } as never))(
      "create_contact",
      { name: "B" },
      other,
    );
    expect(codeOf(e1 as never)).toBe("conflict");
    const ctx = await approved(db, "create_contact", agent("k2"), input);
    const e2 = await executorFor(
      createContactDef({ prepare, risk: "R2" } as never),
    )("create_contact", input, {
      ...ctx,
      approvalBy: "auto",
      approvalMode: "auto",
    });
    expect(codeOf(e2 as never)).toBe("forbidden");
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe("an Auto claim asks the policy again", () => {
  const auto = async (risk: "R1" | "R2", mode: "auto" | "manual" = "auto") => {
    const execute = executorFor(createContactDef({ risk }));
    const ctx = await approved(db, "create_contact", agent(), input);
    const run = {
      ...ctx,
      approvalBy: "auto" as const,
      approvalMode: mode,
    };
    return { run, ctx, result: await execute("create_contact", input, run) };
  };

  it("R1 in Auto runs, decided_by auto", async () => {
    const { ctx, result } = await auto("R1");
    expect(result.ok).toBe(true);
    expect(await stateOf(ctx.approvalId!)).toMatchObject({
      status: "done",
      decidedBy: "auto",
    });
  });

  it.each([
    ["R2 in Auto", "R2", "auto"],
    ["R1 in Manual", "R1", "manual"],
  ] as const)("%s is refused and stays pending", async (_n, risk, mode) => {
    const { ctx, result } = await auto(risk, mode);
    expect(codeOf(result as never)).toBe("forbidden");
    expect(await contactCount(db)).toBe(0);
    expect((await stateOf(ctx.approvalId!)).status).toBe("pending");
  });

  it("a user decision on R2 runs", async () => {
    const execute = executorFor(createContactDef({ risk: "R2" }));
    const ctx = await approved(db, "create_contact", agent(), input);
    expect((await execute("create_contact", input, ctx)).ok).toBe(true);
  });
});

describe("an approval covers exactly the stored input", () => {
  const pendingAfter = async (
    ctx: Awaited<ReturnType<typeof approved>>,
    run: Record<string, unknown>,
  ) => {
    const execute = executorFor(createContactDef());
    const r = await execute("create_contact", run, ctx);
    return { r, status: (await stateOf(ctx.approvalId!)).status };
  };

  it("another input is a conflict, nothing written, still pending", async () => {
    const ctx = await approved(db, "create_contact", agent(), input);
    const { r, status } = await pendingAfter(ctx, { name: "B" });
    expect(codeOf(r as never)).toBe("conflict");
    expect(status).toBe("pending");
    expect(await contactCount(db)).toBe(0);
  });

  it("another field order is the same input", async () => {
    const stored = { name: "A", note: "x" };
    const ctx = await approved(db, "create_contact", agent(), {
      note: "x",
      name: "A",
    });
    const execute = executorFor(
      createContactDef({
        input: z.object({ name: z.string(), note: z.string() }),
      }),
    );
    expect((await execute("create_contact", stored, ctx)).ok).toBe(true);
  });

  it("an edited input is what runs: the original is refused", async () => {
    const ctx = await approved(db, "create_contact", agent(), input, {
      editedInput: { name: "Edited" },
    });
    const { r, status } = await pendingAfter(ctx, input);
    expect(codeOf(r as never)).toBe("conflict");
    expect(status).toBe("pending");
    const ok = await executorFor(createContactDef())(
      "create_contact",
      { name: "Edited" },
      ctx,
    );
    expect(ok.ok).toBe(true);
  });
});

describe("an approval covers who asked", () => {
  const T1 = "77777777-7777-4777-8777-777777777777";
  const T2 = "88888888-8888-4888-8888-888888888888";

  it("another thread", async () => {
    await db.execute(
      sql`insert into ai_chat_thread (id, org_id, user_id, title, messages_json) values (${T1}, ${ORG}, ${USER}, 't', '[]'), (${T2}, ${ORG}, ${USER}, 't', '[]')`,
    );
    const ctx = await approved(
      db,
      "create_contact",
      ctxFor(db, {
        channel: "agent",
        idempotencyKey: "k1",
        actor: { kind: "agent", threadId: T1 },
      }),
      input,
    );
    const execute = executorFor(createContactDef());
    const r = await execute("create_contact", input, {
      ...ctx,
      actor: { kind: "agent", threadId: T2 },
    });
    expect(codeOf(r as never)).toBe("conflict");
    expect(await contactCount(db)).toBe(0);
    const none = await execute("create_contact", input, {
      ...ctx,
      actor: { kind: "agent", threadId: null },
    });
    expect(codeOf(none as never)).toBe("conflict");
    const same = await execute("create_contact", input, ctx);
    expect(same.ok).toBe(true);
  });

  it("another MCP client", async () => {
    const ctx = await approved(
      db,
      "create_contact",
      ctxFor(db, { channel: "mcp", idempotencyKey: "k1" }),
      input,
    );
    const execute = executorFor(createContactDef());
    const r = await execute("create_contact", input, {
      ...ctx,
      actor: { kind: "mcp_client", clientId: "client-2" },
    });
    expect(codeOf(r as never)).toBe("conflict");
    expect(await contactCount(db)).toBe(0);
    expect((await stateOf(ctx.approvalId!)).status).toBe("pending");
  });

  it("an MCP proposal approved as an agent, and the reverse", async () => {
    const mcp = await approved(
      db,
      "create_contact",
      ctxFor(db, { channel: "mcp", idempotencyKey: "k1" }),
      input,
    );
    const execute = executorFor(createContactDef());
    const r = await execute("create_contact", input, {
      ...mcp,
      channel: "agent",
      actor: { kind: "agent", threadId: null },
    });
    expect(codeOf(r as never)).toBe("conflict");
  });

  it.each([[{ kind: "user" }], [{ kind: "system", job: "sweep" }]] as const)(
    "an actor of kind %o has no proposals",
    async (actor) => {
      const ctx = await approved(db, "create_contact", agent(), input);
      const r = await executorFor(createContactDef())("create_contact", input, {
        ...ctx,
        actor,
      });
      expect(codeOf(r as never)).toBe("forbidden");
      expect(await contactCount(db)).toBe(0);
      expect((await stateOf(ctx.approvalId!)).status).toBe("pending");
    },
  );
});
