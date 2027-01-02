/**
 * The many-credits bound on a real PostgreSQL, as the app role: 500 credits on one void
 * invoice, no ANALYZE. Runs only with TENANCY_PG=1 and DATABASE_URL naming a migrated
 * database owned by a superuser; CI fails the file when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, describe } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { getRevenue } from "@/lib/reports/queries";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)(
  "500 credits on one void invoice (PostgreSQL)",
  () => {
    let owner: ReturnType<typeof createDb>;
    const org = randomUUID();

    const asApp = <T>(fn: (tx: Db) => Promise<T>) =>
      owner.transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('app.org_id', ${org}, true), set_config('app.user_id', '', true)`,
        );
        await tx.execute(sql`set local role opentab_app`);
        return fn(tx as unknown as Db);
      });

    beforeAll(async () => {
      owner = createDb(process.env.DATABASE_URL!, { max: 4 });
      const c = owner.$client;
      await c.unsafe(
        `insert into organisation (id, name, slug, default_currency, country_code, time_zone) values ('${org}', 'Many credits', 'x-${org}', 'EUR', 'CH', 'UTC')`,
      );
      const cols = `org_id, kind, direction, type_code, origin, issuer, status, number, issue_date, currency_code, exchange_rate, amounts_mode, line_net_total, tax_exclusive_total, tax_inclusive_total, payable_total, number_key`;
      // The void invoice is 100.00; the credits add up to 50.00 (500 x 0.10): it is not covered.
      await c.unsafe(`insert into document (${cols}) values
      ('${org}', 'invoice', 'sale', '380', 'manual', 'external', 'void', 'V-1', '2026-02-10', 'EUR', 1, 'recorded', 100, 100, 100, 100, 'V-1')`);
      await c.unsafe(`insert into document (${cols}, reason)
      select '${org}', 'credit_note', 'sale', '381', 'manual', 'external', 'issued', 'CN-' || g, '2026-02-11', 'EUR', 1, 'recorded', 0.1, 0.1, 0.1, 0.1, 'CN-' || g, 'return'
      from generate_series(1, 500) g`);
      await c.unsafe(`insert into document_link (org_id, from_document_id, to_document_id, type, amount)
      select '${org}', cn.id, v.id, 'credits', 0.10
      from document cn, document v
      where cn.org_id = '${org}' and cn.kind = 'credit_note' and v.org_id = '${org}' and v.kind = 'invoice'`);
    }, 120_000);
    afterAll(async () => {
      for (const table of ["document_link", "document"]) {
        await owner.$client.unsafe(
          `delete from ${table} where org_id = '${org}'`,
        );
      }
      await owner.$client.unsafe(
        `delete from organisation where id = '${org}'`,
      );
      await owner.$client.end();
    });

    it("revenue is 0 and answers within the bound", async () => {
      const t0 = Date.now();
      const r = await asApp((tx) =>
        getRevenue(
          org,
          new Date("2026-01-01T00:00:00Z"),
          new Date("2026-12-31T00:00:00Z"),
          tx,
        ),
      );
      const ms = Date.now() - t0;
      expect(r).toEqual({ total: 0, count: 0 });
      expect(ms, `${ms} ms`).toBeLessThan(2000);
    }, 120_000);
  },
);
