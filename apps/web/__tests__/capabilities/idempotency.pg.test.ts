/**
 * Two calls with one key at the same moment, on two connections as
 * opentab_app, in each phase: prepare, handler, hooks. PGlite has one
 * connection, so these run only against real PostgreSQL (TENANCY_PG=1, see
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
  users,
} from "@opentab/db/schema";
import { CapabilityError } from "@/lib/capabilities/core/errors";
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
const ROLE = `idem_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;

let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** What the test's capability does, per call: counted, and held where asked. */
const probe = {
  runs: 0,
  prepared: 0,
  failFirst: false,
  inPrepare: gate(),
  inHandler: gate(),
  inHook: gate(),
  holdPrepare: false,
  holdHandler: false,
  holdHook: false,
  hookNeverEnds: false,
};

function reset() {
  Object.assign(probe, {
    runs: 0,
    prepared: 0,
    failFirst: false,
    inPrepare: gate(),
    inHandler: gate(),
    inHook: gate(),
    holdPrepare: false,
    holdHandler: false,
    holdHook: false,
    hookNeverEnds: false,
  });
}

const execute = executorFor(
  createContactDef({
    prepare: async () => {
      probe.prepared += 1;
      if (probe.holdPrepare) await probe.inPrepare.opened;
    },
    handler: async (ctx, input) => {
      probe.runs += 1;
      const [row] = await ctx.db
        .insert(contacts)
        .values({
          orgId: ctx.principal.orgId,
          displayName: (input as { name: string }).name,
        })
        .returning({ id: contacts.id });
      if (probe.holdHandler) await probe.inHandler.opened;
      if (probe.failFirst && probe.runs === 1) {
        throw new CapabilityError("not_found", "First call refused.");
      }
      if (probe.holdHook || probe.hookNeverEnds) {
        ctx.afterCommit(() =>
          probe.hookNeverEnds ? new Promise(() => {}) : probe.inHook.opened,
        );
      }
      return { id: row.id };
    },
  }),
);

const call = async (key: string, name = "A") =>
  execute(
    "create_contact",
    { name },
    await approved(
      owner as unknown as Db,
      "create_contact",
      ctxFor(pool as unknown as Db, { channel: "agent", idempotencyKey: key }),
      { name },
    ),
  );

/** Resolves once a statement on the key table waits behind another transaction. */
async function waitingAtTheClaim() {
  await vi.waitFor(
    async () => {
      const rows = await owner.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks l join pg_stat_activity a on a.pid = l.pid
            where not l.granted and a.query ilike '%idempotency_key%'`,
      );
      expect((rows as unknown as { n: number }[])[0]?.n).toBeGreaterThan(0);
    },
    { timeout: 5_000 },
  );
}

const contactRows = async () =>
  (await owner.select().from(contacts).where(eq(contacts.orgId, ORG))).length;

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("one key on two connections", () => {
  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "pg-test-secret";
    owner = createDb(process.env.DATABASE_URL!, { max: 2 });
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
        slug: "idem-pg",
        defaultCurrency: "EUR",
      }),
    );
    await owner
      .insert(users)
      .values({ id: USER, email: "idem-pg@example.test", name: "User" });
  });

  afterAll(async () => {
    await owner.delete(organisations).where(eq(organisations.id, ORG));
    await owner.delete(users).where(eq(users.id, USER));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("handler: the second call waits at the claim, then replays", async () => {
    reset();
    probe.holdHandler = true;
    const first = call("handler-1");
    await vi.waitFor(() => expect(probe.runs).toBe(1));
    const second = call("handler-1");
    await waitingAtTheClaim();
    probe.inHandler.open();
    const results = await Promise.all([first, second]);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(results[0]).not.toHaveProperty("replayed");
    expect(results[1]).toEqual({ ...results[0], replayed: true });
    expect(probe.runs).toBe(1);
    expect(await contactRows()).toBe(1);
    const audits = await owner
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.idempotencyKey, "handler-1"));
    expect(audits).toHaveLength(1);
  });

  it("handler: when the first call rolls back, the second runs", async () => {
    reset();
    const before = await contactRows();
    probe.holdHandler = true;
    probe.failFirst = true;
    const first = call("handler-2");
    await vi.waitFor(() => expect(probe.runs).toBe(1));
    const second = call("handler-2");
    await waitingAtTheClaim();
    probe.inHandler.open();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(b).toMatchObject({ ok: true });
    expect(b).not.toHaveProperty("replayed");
    expect(probe.runs).toBe(2);
    expect(await contactRows()).toBe(before + 1);
  });

  it("prepare: both may prepare, the handler runs once", async () => {
    reset();
    probe.holdPrepare = true;
    const first = call("prepare-1");
    const second = call("prepare-1");
    await vi.waitFor(() => expect(probe.prepared).toBe(2));
    probe.inPrepare.open();
    const results = await Promise.all([first, second]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && r.replayed)).toHaveLength(1);
    expect(probe.runs).toBe(1);
    const again = await call("prepare-1");
    expect(again).toMatchObject({ ok: true, replayed: true });
    expect(probe.prepared).toBe(2);
  });

  it("hooks: the same key gives conflict until they are done", async () => {
    reset();
    probe.holdHook = true;
    const first = call("hooks-1");
    await vi.waitFor(async () => {
      const [row] = await owner
        .select()
        .from(idempotencyKeys)
        .where(eq(idempotencyKeys.key, "hooks-1"));
      expect(row?.response).toBeTruthy();
    });
    const during = await call("hooks-1");
    expect(during).toMatchObject({ ok: false, error: { code: "conflict" } });
    probe.inHook.open();
    const done = await first;
    expect(await call("hooks-1")).toEqual({ ...done, replayed: true });
    expect(probe.runs).toBe(1);
  });

  it("a process lost between the commit and the end: conflict, nothing written twice", async () => {
    reset();
    probe.hookNeverEnds = true;
    void call("lost-1");
    await vi.waitFor(async () => {
      const [row] = await owner
        .select()
        .from(idempotencyKeys)
        .where(eq(idempotencyKeys.key, "lost-1"));
      expect(row?.response).toBeTruthy();
    });
    const before = await contactRows();
    const retry = await call("lost-1");
    expect(retry).toMatchObject({ ok: false, error: { code: "conflict" } });
    const [row] = await owner
      .select()
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.key, "lost-1"));
    expect(row.completedAt).toBeNull();
    expect(probe.runs).toBe(1);
    expect(await contactRows()).toBe(before);
  });
});
