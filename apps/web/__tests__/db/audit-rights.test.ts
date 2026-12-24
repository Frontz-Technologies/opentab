import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { seedOrg, type SeededOrg } from "../helpers/tenant-fixture";

// Rights and cascades of audit_event and idempotency_key, as the roles that will run on a
// real login. The test database logs in as the owner, so every probe switches role first.
// The same rights on a real server: __tests__/db/access.pg.test.ts.

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: SeededOrg;
let b: SeededOrg;

type Tx = Parameters<Parameters<TestDatabase["transaction"]>[0]>[0];

/** One transaction as opentab_app, in the given org (none: no setting at all). */
const asApp = <T>(orgId: string | null, fn: (tx: Tx) => Promise<T>) =>
  db.transaction(async (tx) => {
    if (orgId)
      await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    await tx.execute(sql`set local role opentab_app`);
    return fn(tx);
  });
const asSystem = <T>(fn: (tx: Tx) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`set local role opentab_system`);
    return fn(tx);
  });

/** The SQLSTATE of the error a statement raises, or null when it works. */
const sqlstate = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (e: { code?: string; cause?: { code?: string } }) =>
      e.code ?? e.cause?.code ?? "unknown",
  );
const n = async (table: string, where = "") =>
  Number(
    (
      await db.execute(
        sql.raw(`select count(*)::int as n from ${table} ${where}`),
      )
    ).rows[0].n,
  );

const insertAudit = (tx: Tx, orgId: string, outcome = "ok") =>
  tx.execute(
    sql`insert into audit_event (org_id, actor_kind, channel, capability, entity, outcome)
        values (${orgId}, 'agent', 'agent', 'create_contact', 'contact', ${outcome})`,
  );

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  a = await seedOrg(db, "ar-a");
  b = await seedOrg(db, "ar-b");
});
afterAll(async () => {
  await teardown();
});

describe("audit_event rights of opentab_app (append-only)", () => {
  it("adds a row for its own organisation and reads it back", async () => {
    await asApp(a.orgId, async (tx) => {
      await insertAudit(tx, a.orgId, "forbidden");
      const rows = await tx.execute(
        sql`select outcome from audit_event where outcome = 'forbidden'`,
      );
      expect(rows.rows).toHaveLength(1);
    });
  });

  it.each([
    ["update", "update audit_event set outcome = 'x'"],
    ["delete", "delete from audit_event"],
    ["truncate", "truncate audit_event"],
  ])(
    "refuses %s with 42501, for a row of its own organisation too",
    async (_n, text) => {
      const before = await n("audit_event");
      expect(
        await sqlstate(asApp(a.orgId, (tx) => tx.execute(sql.raw(text)))),
      ).toBe("42501");
      expect(await n("audit_event")).toBe(before);
    },
  );

  it("cannot write a row for another organisation", async () => {
    expect(
      await sqlstate(asApp(a.orgId, (tx) => insertAudit(tx, b.orgId))),
    ).toBe("42501");
  });

  it("reads and writes fail with no organisation set", async () => {
    expect(
      await sqlstate(
        asApp(null, (tx) => tx.execute(sql`select 1 from audit_event`)),
      ),
    ).toBeOneOf(["42704", "22P02"]);
    expect(
      await sqlstate(asApp(null, (tx) => insertAudit(tx, a.orgId))),
    ).toBeOneOf(["42704", "22P02"]);
  });

  it("is a table opentab_system cannot touch at all", async () => {
    expect(
      await sqlstate(
        asSystem((tx) => tx.execute(sql`select 1 from audit_event`)),
      ),
    ).toBe("42501");
    expect(
      await sqlstate(
        asSystem((tx) => tx.execute(sql`delete from audit_event`)),
      ),
    ).toBe("42501");
  });
});

describe("idempotency_key rights", () => {
  it("lets opentab_app claim and answer a key of its organisation, and refuses to delete it", async () => {
    await asApp(a.orgId, async (tx) => {
      await tx.execute(
        sql`insert into idempotency_key (org_id, user_id, key, capability, input_hash)
            values (${a.orgId}, ${a.userId}, 'rights-1', 'c', 'h')`,
      );
      await tx.execute(
        sql`update idempotency_key set response = '{"ok":true}'::jsonb, completed_at = now() where key = 'rights-1'`,
      );
    });
    // A key is never released: only the daily purge removes one.
    expect(
      await sqlstate(
        asApp(a.orgId, (tx) =>
          tx.execute(sql`delete from idempotency_key where key = 'rights-1'`),
        ),
      ),
    ).toBe("42501");
    expect(await n("idempotency_key", "where key = 'rights-1'")).toBe(1);
  });

  it("lets opentab_system delete by age and read the age, never an answer", async () => {
    await db.execute(
      sql`insert into idempotency_key (org_id, user_id, key, capability, input_hash, response, created_at)
          values (${a.orgId}, ${a.userId}, 'sys-old', 'c', 'h', '{"secret":1}'::jsonb, now() - interval '2 days')`,
    );
    expect(
      await sqlstate(
        asSystem((tx) => tx.execute(sql`select response from idempotency_key`)),
      ),
    ).toBe("42501");
    expect(
      await sqlstate(
        asSystem((tx) => tx.execute(sql`select key from idempotency_key`)),
      ),
    ).toBe("42501");
    expect(
      await sqlstate(
        asSystem((tx) =>
          tx.execute(sql`update idempotency_key set response = null`),
        ),
      ),
    ).toBe("42501");
    await asSystem(async (tx) => {
      const res = await tx.execute(
        sql`delete from idempotency_key where created_at < now() - interval '24 hours' returning created_at`,
      );
      expect(res.rows).toHaveLength(1);
    });
    expect(await n("idempotency_key", "where key = 'sys-old'")).toBe(0);
  });
});

describe("deletion", () => {
  it("removes the rows of both tables with the organisation, as opentab_app", async () => {
    const c = await seedOrg(db, "ar-c");
    expect(await n("audit_event", `where org_id = '${c.orgId}'`)).toBe(1);
    expect(await n("idempotency_key", `where org_id = '${c.orgId}'`)).toBe(1);
    await asApp(c.orgId, (tx) =>
      tx.execute(sql`delete from organisation where id = ${c.orgId}`),
    );
    expect(await n("audit_event", `where org_id = '${c.orgId}'`)).toBe(0);
    expect(await n("idempotency_key", `where org_id = '${c.orgId}'`)).toBe(0);
    expect(
      await n("audit_event", `where org_id = '${a.orgId}'`),
    ).toBeGreaterThan(0);
  });

  it("removes a deleted user's keys and leaves their audit rows unchanged, as opentab_app", async () => {
    const d = await seedOrg(db, "ar-d");
    const before = (
      await db.execute(
        sql`select * from audit_event where org_id = ${d.orgId} order by id`,
      )
    ).rows;
    expect(before).toHaveLength(1);
    // As opentab_app: the cascade must work without a DELETE right on the key table.
    await asApp(d.orgId, async (tx) => {
      await tx.execute(
        sql`delete from org_membership where user_id = ${d.userId}`,
      );
      await tx.execute(sql`delete from "user" where id = ${d.userId}`);
    });
    expect(await n("idempotency_key", `where org_id = '${d.orgId}'`)).toBe(0);
    const after = (
      await db.execute(
        sql`select * from audit_event where org_id = ${d.orgId} order by id`,
      )
    ).rows;
    expect(after).toEqual(before);
    expect(after[0].user_id).toBe(d.userId);
  });
});
