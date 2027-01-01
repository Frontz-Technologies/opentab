/**
 * The same bound on a real PostgreSQL: a fresh import, every report reader, as the
 * app role. Runs only with TENANCY_PG=1 and DATABASE_URL naming a migrated database
 * owned by a superuser; CI fails the file when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { BOUND_MS, SEED_FIGURES, seedImport, timeReaders } from "./import-seed";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("readers on a fresh import (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  const org = randomUUID();
  const otherOrg = randomUUID();
  const contact = randomUUID();

  const asApp = <T>(orgId: string, fn: (tx: Db) => Promise<T>) =>
    owner.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    });

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 4 });
    for (const id of [org, otherOrg]) {
      await owner.$client.unsafe(
        `insert into organisation (id, name, slug, default_currency, country_code, time_zone) values ('${id}', 'Fresh import', 'x-${id}', 'EUR', 'CH', 'UTC')`,
      );
    }
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${org}', 'C')`,
    );
    await seedImport(owner, org, contact);
  }, 120_000);
  afterAll(async () => {
    for (const id of [org, otherOrg]) {
      for (const table of [
        "document_link",
        "document_line_tax",
        "document_line",
        "document",
        "contact",
      ]) {
        await owner.$client.unsafe(
          `delete from ${table} where org_id = '${id}'`,
        );
      }
      await owner.$client.unsafe(`delete from organisation where id = '${id}'`);
    }
    await owner.$client.end();
  });

  it("answers within the bound and gives the hand-calculated figures", async () => {
    const { timings, results } = await asApp(org, (tx) => timeReaders(org, tx));
    expect(results.revenue).toEqual(SEED_FIGURES.revenue);
    expect(results.expenseTotal).toEqual(SEED_FIGURES.expenseTotal);
    expect(results.outstanding).toMatchObject({
      total: SEED_FIGURES.owed.total,
      count: SEED_FIGURES.owed.count,
    });
    expect(
      Math.max(...Object.values(timings)),
      JSON.stringify(timings),
    ).toBeLessThan(BOUND_MS);
  }, 300_000);

  it("the other organisation reads nothing of it", async () => {
    const { results } = await asApp(otherOrg, (tx) =>
      timeReaders(otherOrg, tx),
    );
    expect(results.revenue).toEqual({ total: 0, count: 0 });
  }, 60_000);
});
