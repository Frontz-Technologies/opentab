import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDbAt, type TestDatabase } from "@opentab/db/test-utils";
import {
  seedOrg,
  seedProposal,
  type SeededOrg,
} from "../helpers/tenant-fixture";

// A deploy whose roles already hold rights on the older tables gets the proposal table with the next migration.

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: SeededOrg;
let b: SeededOrg;

type Tx = Parameters<Parameters<TestDatabase["transaction"]>[0]>[0];

const as = <T>(
  role: string,
  orgId: string | null,
  fn: (tx: Tx) => Promise<T>,
) =>
  db.transaction(async (tx) => {
    if (orgId) {
      await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    }
    await tx.execute(sql.raw(`set local role ${role}`));
    return fn(tx);
  });
const sqlstate = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (e: { code?: string; cause?: { code?: string } }) =>
      e.code ?? e.cause?.code ?? "unknown",
  );

beforeAll(async () => {
  const at = await createTestDbAt("_line_policies");
  db = at.db;
  teardown = at.teardown;
  for (const text of [
    "create role opentab_app nologin nosuperuser nobypassrls",
    "create role opentab_system nologin nosuperuser bypassrls",
    "grant usage on schema public to opentab_app, opentab_system",
    "grant select, insert, update, delete on all tables in schema public to opentab_app",
    "grant select on all tables in schema public to opentab_system",
  ]) {
    await db.execute(sql.raw(text));
  }
  a = await seedOrg(db, "up-a");
  b = await seedOrg(db, "up-b");
  await at.upgrade();
  await seedProposal(db, a);
  await seedProposal(db, b);
}, 120_000);
afterAll(async () => {
  await teardown();
});

describe("a database that already has its rights, upgraded to the proposal table", () => {
  it("lets the app read and decide its own organisation's proposal only", async () => {
    const seen = await as("opentab_app", a.orgId, (tx) =>
      tx.execute(sql`select org_id from proposal`),
    );
    expect(seen.rows).toEqual([{ org_id: a.orgId }]);
    await as("opentab_app", a.orgId, (tx) =>
      tx.execute(
        sql`update proposal set status = 'rejected', decided_at = now()`,
      ),
    );
    const other = await as("opentab_app", b.orgId, (tx) =>
      tx.execute(sql`select status from proposal`),
    );
    expect(other.rows).toEqual([{ status: "pending" }]);
  });

  it("lets the sweep delete, and read nothing of the payload", async () => {
    expect(
      await sqlstate(
        as("opentab_system", null, (tx) =>
          tx.execute(sql`select input from proposal`),
        ),
      ),
    ).toBe("42501");
    await as("opentab_system", null, (tx) =>
      tx.execute(sql`delete from proposal where status = 'rejected'`),
    );
    const left = await as("opentab_app", a.orgId, (tx) =>
      tx.execute(sql`select 1 from proposal`),
    );
    expect(left.rows).toEqual([]);
  });
});
