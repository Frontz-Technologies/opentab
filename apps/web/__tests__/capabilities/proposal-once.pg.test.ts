/**
 * A proposal runs once: the claim, the write and the audit row share one
 * transaction. These tests use real connections as opentab_app (PGlite has
 * one), so they run only against real PostgreSQL (TENANCY_PG=1, see
 * tenancy.pg.test.ts); CI fails them there when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  auditEvents,
  contacts,
  idempotencyKeys,
  organisations,
  proposals,
  users,
} from "@opentab/db/schema";
import {
  approved,
  createContactDef,
  ctxFor,
  executorFor,
  ORG,
  USER,
} from "../helpers/capability-fixtures";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const ROLE = `once_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;

let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;

const probe = {
  runs: 0,
  hold: false,
  pid: 0,
  release: () => {},
  held: Promise.resolve(),
};

function holdHandler() {
  probe.hold = true;
  probe.held = new Promise<void>((resolve) => (probe.release = resolve));
}

const execute = executorFor(
  createContactDef({
    handler: async (ctx, input) => {
      probe.runs += 1;
      const pid = await ctx.db.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      probe.pid = (pid as unknown as { pid: number }[])[0].pid;
      const [row] = await ctx.db
        .insert(contacts)
        .values({
          orgId: ctx.principal.orgId,
          displayName: (input as { name: string }).name,
        })
        .returning({ id: contacts.id });
      if (probe.hold) await probe.held;
      await ctx.db.execute(sql`select 1`);
      return { id: row.id };
    },
  }),
);

const ctxOf = (
  proposalCtx: Awaited<ReturnType<typeof approved>>,
  key: string,
) => ({
  ...proposalCtx,
  idempotencyKey: key,
});
const newProposal = () =>
  approved(
    owner as unknown as Db,
    "create_contact",
    ctxFor(pool as unknown as Db, { channel: "agent", idempotencyKey: "x" }),
    { name: "A" },
  );
const run = (ctx: Awaited<ReturnType<typeof approved>>, key: string) =>
  execute("create_contact", { name: "A" }, ctxOf(ctx, key));

async function waitingOnTheProposal() {
  await vi.waitFor(
    async () => {
      const rows = await owner.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks l join pg_stat_activity a on a.pid = l.pid
            where not l.granted and a.query ilike '%"proposal"%'`,
      );
      expect((rows as unknown as { n: number }[])[0]?.n).toBeGreaterThan(0);
    },
    { timeout: 5_000 },
  );
}

const contactRows = async () =>
  (await owner.select().from(contacts).where(eq(contacts.orgId, ORG))).length;
const stateOf = async (id: string) =>
  (await owner.select().from(proposals).where(eq(proposals.id, id)))[0].status;

function reset() {
  Object.assign(probe, { runs: 0, hold: false, pid: 0 });
}

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("one proposal on real connections", () => {
  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "pg-test-secret";
    owner = createDb(process.env.DATABASE_URL!, { max: 3 });
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    const url = new URL(process.env.DATABASE_URL!);
    url.username = ROLE;
    url.password = PASSWORD;
    pool = createDb(url.toString(), { max: 6 });
    await owner.insert(organisations).values(
      testOrg({
        id: ORG,
        name: "Org",
        slug: "once-pg",
        defaultCurrency: "EUR",
      }),
    );
    await owner
      .insert(users)
      .values({ id: USER, email: "once-pg@example.test", name: "User" });
  });

  afterAll(async () => {
    await owner.delete(organisations).where(eq(organisations.id, ORG));
    await owner.delete(users).where(eq(users.id, USER));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("two approvals at once: one runs, the other gets conflict", async () => {
    reset();
    holdHandler();
    const ctx = await newProposal();
    const first = run(ctx, "once-a");
    await vi.waitFor(() => expect(probe.runs).toBe(1));
    const second = run(ctx, "once-b");
    await waitingOnTheProposal();
    probe.release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok).toBe(true);
    expect(b).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(probe.runs).toBe(1);
    expect(await contactRows()).toBe(1);
    expect(await stateOf(ctx.approvalId!)).toBe("done");
    const audits = await owner
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.approvalId, ctx.approvalId!));
    expect(audits.map((r) => r.outcome).sort()).toEqual(["conflict", "ok"]);
  });

  it.each(["rejected", "withdrawn"])(
    "an approval against a decision to be %s: the first one commits wins",
    async (status) => {
      reset();
      holdHandler();
      const before = await contactRows();
      const ctx = await newProposal();
      const approving = run(ctx, `vs-${status}`);
      await vi.waitFor(() => expect(probe.runs).toBe(1));
      const deciding = (async () =>
        owner
          .update(proposals)
          .set({ status, decidedAt: sql`now()` })
          .where(
            sql`${proposals.id} = ${ctx.approvalId} and ${proposals.status} = 'pending'`,
          )
          .returning({ id: proposals.id }))();
      await waitingOnTheProposal();
      probe.release();
      const [result, decided] = await Promise.all([approving, deciding]);
      expect(result.ok).toBe(true);
      expect(decided).toEqual([]);
      expect(await stateOf(ctx.approvalId!)).toBe("done");
      expect(await contactRows()).toBe(before + 1);
    },
  );

  it("a decision first: the approval gets conflict and writes nothing", async () => {
    reset();
    const before = await contactRows();
    const ctx = await newProposal();
    await owner
      .update(proposals)
      .set({ status: "withdrawn", decidedAt: sql`now()` })
      .where(eq(proposals.id, ctx.approvalId!));
    const r = await run(ctx, "decided-first");
    expect(r).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await contactRows()).toBe(before);
  });

  it("after the key is purged, the same proposal does not run again", async () => {
    reset();
    const before = await contactRows();
    const ctx = await newProposal();
    expect((await run(ctx, "purged-1")).ok).toBe(true);
    await owner
      .delete(idempotencyKeys)
      .where(eq(idempotencyKeys.key, "purged-1"));
    const again = await run(ctx, "purged-1");
    expect(again).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await contactRows()).toBe(before + 1);
  });

  it("the connection dies before the commit: nothing is kept, the proposal stays pending", async () => {
    reset();
    holdHandler();
    const before = await contactRows();
    const ctx = await newProposal();
    const dying = run(ctx, "crash-1");
    await vi.waitFor(() => expect(probe.runs).toBe(1));
    await owner.execute(sql`select pg_terminate_backend(${probe.pid})`);
    probe.release();
    expect((await dying).ok).toBe(false);
    expect(await stateOf(ctx.approvalId!)).toBe("pending");
    expect(await contactRows()).toBe(before);
    probe.hold = false;
    expect((await run(ctx, "crash-2")).ok).toBe(true);
    expect(await stateOf(ctx.approvalId!)).toBe("done");
    expect(await contactRows()).toBe(before + 1);
  });
});
