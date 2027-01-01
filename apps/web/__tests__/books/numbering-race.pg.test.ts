/**
 * Two issues at once on a real PostgreSQL: the series row lock makes the second wait, and
 * both numbers come after the numbers synced from elsewhere. Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database owned by a superuser; CI fails the file when
 * TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { allocateNumber } from "@/lib/books/numbering";
import { saveSeries } from "@/lib/books/series-settings";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";
import { createDb, type Db } from "@opentab/db";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("number allocation race (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  const org = randomUUID();

  /** One transaction as opentab_app inside the organisation. */
  const asApp = <T>(fn: (tx: Db) => Promise<T>, orgId = org) =>
    owner.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    });

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 8 });
    await owner.$client.unsafe(
      `insert into organisation (id, name, slug, default_currency, country_code, time_zone) values ('${org}', 'Race', 'x-${org}', 'EUR', 'CH', 'UTC')`,
    );
    const contact = randomUUID();
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${org}', 'C')`,
    );
    // Three invoices as the myDATA sync stores them: series, a space, the aa.
    for (const aa of [1, 2, 3]) {
      await owner.$client.unsafe(
        `insert into document (id, org_id, kind, direction, origin, integration, issuer, status, type_code, contact_id, issue_date, currency_code, exchange_rate, amounts_mode, number, line_net_total, tax_exclusive_total, tax_inclusive_total, payable_total, number_key)
         values ('${randomUUID()}', '${org}', 'invoice', 'sale', 'integration', 'mydata', 'external', 'issued', '380', '${contact}', '2026-02-10', 'EUR', 1, 'computed', 'INV ${aa}', 100, 100, 100, 100, 'INV ${aa}')`,
      );
    }
  });
  afterAll(async () => {
    await owner.$client.unsafe(`delete from document where org_id = '${org}'`);
    await owner.$client.unsafe(
      `delete from document_series where org_id = '${org}'`,
    );
    await owner.$client.unsafe(`delete from contact where org_id = '${org}'`);
    await owner.$client.unsafe(`delete from organisation where id = '${org}'`);
    await owner.$client.end();
  });

  it("two issues at once get different numbers after the synced ones, no gap", async () => {
    let firstPid = 0;
    let claimed!: () => void;
    const first = new Promise<void>((r) => (claimed = r));
    let commit!: () => void;
    const held = new Promise<void>((r) => (commit = r));
    const a = asApp(async (tx) => {
      const n = await allocateNumber(tx, org, "invoice");
      firstPid = await backendPid(
        tx as unknown as Parameters<typeof backendPid>[0],
      );
      claimed();
      await held;
      return n.number;
    });
    await first;
    const b = asApp((tx) => allocateNumber(tx, org, "invoice"));
    // The second issue must be waiting on the series row before the first commits.
    await vi.waitFor(
      async () =>
        expect(await waitingBehind(owner, firstPid)).toBeGreaterThan(0),
      { timeout: 10_000, interval: 50 },
    );
    commit();
    const numbers = [await a, (await b).number];
    expect(numbers).toEqual(["INV-0004", "INV-0005"]);
    const [series] = await owner.$client.unsafe(
      `select next_number from document_series where org_id = '${org}'`,
    );
    expect(series.next_number).toBe(6);
  });

  it("two equal first saves at once leave one default series", async () => {
    for (let round = 0; round < 10; round++) {
      const raceOrg = randomUUID();
      await owner.$client.unsafe(
        `insert into organisation (id, name, slug, default_currency, country_code, time_zone) values ('${raceOrg}', 'Race', 'x-${raceOrg}', 'EUR', 'CH', 'UTC')`,
      );
      try {
        await Promise.all([
          asApp(
            (tx) => saveSeries(tx, raceOrg, "invoice", { prefix: "R-" }),
            raceOrg,
          ),
          asApp(
            (tx) => saveSeries(tx, raceOrg, "invoice", { prefix: "R-" }),
            raceOrg,
          ),
        ]);
        const rows = await owner.$client.unsafe(
          `select prefix from document_series where org_id = '${raceOrg}'`,
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].prefix).toBe("R-");
      } finally {
        await owner.$client.unsafe(
          `delete from document_series where org_id = '${raceOrg}'`,
        );
        await owner.$client.unsafe(
          `delete from organisation where id = '${raceOrg}'`,
        );
      }
    }
  });
});
