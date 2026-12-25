import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  seedOrg,
  seedProposal,
  type SeededOrg,
} from "../helpers/tenant-fixture";

// Rights of proposal as the roles that run on a real login (the test login is the owner, so
// each probe switches role). The same rights on a real server: access.pg.test.ts.

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: SeededOrg;
let b: SeededOrg;

type Tx = Parameters<Parameters<TestDatabase["transaction"]>[0]>[0];

const asApp = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    await tx.execute(sql`set local role opentab_app`);
    return fn(tx);
  });
const asSystem = <T>(fn: (tx: Tx) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`set local role opentab_system`);
    return fn(tx);
  });
const sqlstate = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (e: { code?: string; cause?: { code?: string } }) =>
      e.code ?? e.cause?.code ?? "unknown",
  );
const insert = (tx: Tx, o: SeededOrg, capability: string) =>
  tx.execute(
    sql`insert into proposal (org_id, user_id, channel, actor_kind, capability, input, diff, expires_at)
        values (${o.orgId}, ${o.userId}, 'agent', 'agent', ${capability}, '{}', '{}', now() + interval '7 days')`,
  );

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  a = await seedOrg(db, "pr-a");
  b = await seedOrg(db, "pr-b");
  await seedProposal(db, a);
  await seedProposal(db, b);
});
afterAll(async () => {
  await teardown();
});

describe("proposal rights of opentab_app", () => {
  it("adds, reads, changes and removes a row of its own organisation", async () => {
    await asApp(a.orgId, async (tx) => {
      await insert(tx, a, "own");
      await tx.execute(
        sql`update proposal set status = 'done', decided_at = now() where capability = 'own'`,
      );
      const rows = await tx.execute(
        sql`select status from proposal where capability = 'own'`,
      );
      expect(rows.rows).toEqual([{ status: "done" }]);
      await tx.execute(sql`delete from proposal where capability = 'own'`);
    });
  });

  it("cannot write a row for another organisation, and sees none of theirs", async () => {
    expect(await sqlstate(asApp(a.orgId, (tx) => insert(tx, b, "x")))).toBe(
      "42501",
    );
    const seen = await asApp(a.orgId, (tx) =>
      tx.execute(sql`select org_id from proposal`),
    );
    expect(new Set(seen.rows.map((r) => r.org_id))).toEqual(new Set([a.orgId]));
  });
});

describe("proposal rights of opentab_system", () => {
  it("reads the dates and the status, and deletes", async () => {
    await asSystem(async (tx) => {
      const read = await tx.execute(
        sql`select status, decided_at, expires_at from proposal`,
      );
      expect(read.rows.length).toBeGreaterThan(0);
      const del = await tx.execute(
        sql`delete from proposal where expires_at < now() - interval '1 year'`,
      );
      expect(del.affectedRows).toBe(0);
    });
  });

  it.each([
    ["the input", "select input from proposal"],
    ["the diff", "select diff from proposal"],
    ["the note", "select note from proposal"],
    ["the user", "select user_id from proposal"],
    ["an insert", "insert into proposal (org_id) values (gen_random_uuid())"],
    ["an update", "update proposal set status = 'done'"],
  ])("refuses %s with 42501", async (_n, text) => {
    expect(await sqlstate(asSystem((tx) => tx.execute(sql.raw(text))))).toBe(
      "42501",
    );
  });
});
