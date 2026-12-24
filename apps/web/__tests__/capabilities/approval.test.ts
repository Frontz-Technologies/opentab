import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  auditEvents,
  organisations,
  proposals,
  users,
} from "@opentab/db/schema";
import { CapabilityError } from "@/lib/capabilities/core/errors";
import {
  approved,
  contactCount,
  createContactDef,
  ctxFor,
  executorFor,
  setupDb,
} from "../helpers/capability-fixtures";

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

  it("an approval id without its revision is no approval", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent());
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

describe("the proposal is claimed in the command's transaction", () => {
  it("marks it done with who decided, and the audit row names it", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent());
    expect((await execute("create_contact", input, ctx)).ok).toBe(true);
    const row = await stateOf(ctx.approvalId!);
    expect(row).toMatchObject({ status: "done", decidedBy: "user" });
    expect(row.decidedAt).toBeInstanceOf(Date);
    const [audit] = await db.select().from(auditEvents);
    expect(audit).toMatchObject({ outcome: "ok", approvalId: ctx.approvalId });
  });

  it("runs once: the same proposal with a new key is a conflict", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent("k1"));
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
    const ctx = await approved(db, "create_contact", agent());
    const r = await execute("create_contact", input, ctx);
    expect(codeOf(r as never)).toBe("not_found");
    expect((await stateOf(ctx.approvalId!)).status).toBe("pending");
  });

  it("a replay of the key does not need the proposal again", async () => {
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent());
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
    ["another channel", (id: string) => ({ channel: "mcp", id })],
    [
      "an expired one",
      (id: string) => ({ expiresAt: new Date(Date.now() - 1000), id }),
    ],
    ["a decided one", (id: string) => ({ status: "rejected", id })],
  ])("%s: conflict, nothing written", async (_n, change) => {
    await db
      .insert(users)
      .values({ id: OTHER, email: "other@example.test", name: "Other" });
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent());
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
      .values({ id: orgB, name: "B", slug: "b", defaultCurrency: "EUR" });
    const execute = executorFor(createContactDef());
    const ctx = await approved(db, "create_contact", agent());
    const r = await execute("create_contact", input, {
      ...ctx,
      principal: { ...ctx.principal, orgId: orgB },
    });
    expect(codeOf(r as never)).toBe("conflict");
    expect(await contactCount(db)).toBe(0);
    expect((await stateOf(ctx.approvalId!)).status).toBe("pending");
  });
});

describe("an Auto claim asks the policy again", () => {
  const auto = async (risk: "R1" | "R2", mode: "auto" | "manual" = "auto") => {
    const execute = executorFor(createContactDef({ risk }));
    const ctx = await approved(db, "create_contact", agent());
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
    const ctx = await approved(db, "create_contact", agent());
    expect((await execute("create_contact", input, ctx)).ok).toBe(true);
  });
});
