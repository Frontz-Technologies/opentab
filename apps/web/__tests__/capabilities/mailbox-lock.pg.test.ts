/**
 * Two connections, one organisation: a mailbox save must wait for another
 * save's lock, and a blank password must never reach a new host. PGlite has one
 * connection, so these run only against real PostgreSQL (TENANCY_PG=1, see
 * tenancy.pg.test.ts); CI fails them there when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { mailboxAccounts, organisations } from "@opentab/db/schema";
import { saveMailboxAccount } from "@/lib/mailbox";
import { inOrg } from "@/lib/tenancy";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const ROLE = `mailbox_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;
const orgs = [randomUUID(), randomUUID(), randomUUID()];

let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;

const form = (over: Record<string, unknown> = {}) => ({
  preset: "custom",
  host: "93.184.216.34",
  port: 993,
  security: "tls",
  username: "robot@example.test",
  password: "first-secret",
  folder: "INBOX",
  enabled: true,
  maxAgeDays: 30,
  ...over,
});

const scope = <T>(orgId: string, fn: (tx: Db) => Promise<T>) =>
  inOrg({ orgId }, fn, { base: pool as unknown as Db });

const save = (orgId: string, input: ReturnType<typeof form>) =>
  scope(orgId, (tx) => saveMailboxAccount(orgId, input as never, tx, "public"));

/** Holds the lock (and any work done under it) until `release` is called. */
function holdSave(orgId: string, input: ReturnType<typeof form>) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let held!: () => void;
  const isHeld = new Promise<void>((resolve) => (held = resolve));
  const done = scope(orgId, async (tx) => {
    const outcome = await saveMailboxAccount(
      orgId,
      input as never,
      tx,
      "public",
    );
    held();
    await gate;
    return outcome;
  });
  return { release, isHeld, done };
}

/** Resolves once another connection queues for an advisory lock. */
async function waitingForLock(): Promise<boolean> {
  await vi.waitFor(
    async () => {
      const rows = await owner.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`,
      );
      expect((rows as unknown as { n: number }[])[0]?.n).toBeGreaterThan(0);
    },
    { timeout: 5_000 },
  );
  return true;
}

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("mailbox save lock on two connections", () => {
  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = "ab".repeat(32);
    owner = createDb(process.env.DATABASE_URL!, { max: 2 });
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    const url = new URL(process.env.DATABASE_URL!);
    url.username = ROLE;
    url.password = PASSWORD;
    pool = createDb(url.toString(), { max: 4 });
    await owner.insert(organisations).values(
      orgs.map((id) =>
        testOrg({
          id,
          name: id,
          slug: `m-${id}`,
          defaultCurrency: "EUR",
        }),
      ),
    );
  });

  afterAll(async () => {
    await owner
      .delete(mailboxAccounts)
      .where(inArray(mailboxAccounts.orgId, orgs));
    await owner.delete(organisations).where(inArray(organisations.id, orgs));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it.each([
    ["no mailbox yet", false],
    ["a mailbox already saved", true],
  ])("a save waits for the lock, with %s", async (_label, withRow) => {
    const orgId = withRow ? orgs[1] : orgs[0];
    if (withRow) expect((await save(orgId, form())).kind).toBe("ok");
    const first = holdSave(orgId, form({ password: "second-secret" }));
    await first.isHeld;
    let finished = false;
    const second = save(
      orgId,
      form({ host: "93.184.216.35", password: "third-secret" }),
    ).then((r) => {
      finished = true;
      return r;
    });
    // The second save is queued behind the lock, not running.
    expect(await waitingForLock()).toBe(true);
    expect(finished).toBe(false);
    first.release();
    expect((await first.done).kind).toBe("ok");
    expect((await second).kind).toBe("ok");
    const [row] = await owner
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    expect(row.host).toBe("93.184.216.35");
  });

  it("never sends the old password to a new host", async () => {
    const orgId = orgs[2];
    expect((await save(orgId, form())).kind).toBe("ok");
    const [before] = await owner
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    // A change of host with a new password is still open when a blank-password
    // save for the old host arrives.
    const change = holdSave(
      orgId,
      form({ host: "93.184.216.36", password: "new-host-secret" }),
    );
    await change.isHeld;
    const blank = save(orgId, form({ password: "" }));
    expect(await waitingForLock()).toBe(true);
    change.release();
    await change.done;
    expect(await blank).toEqual({ kind: "error", code: "password_required" });
    const [after] = await owner
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    expect(after.host).toBe("93.184.216.36");
    expect(after.passwordEncrypted).not.toBe(before.passwordEncrypted);
  });
});
