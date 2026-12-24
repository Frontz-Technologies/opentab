/**
 * The line and attachment policies on a real PostgreSQL, with 30,000 documents of five lines
 * each: the foreign-key index is still used, other organisations stay invisible, and the plans
 * and times of the common queries go to the log. Runs only with TENANCY_PG=1 and DATABASE_URL
 * naming a migrated database owned by a superuser; CI fails the file when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@opentab/db";

type Sql = ReturnType<typeof createDb>["$client"];
const enabled = process.env.TENANCY_PG === "1";
const A = randomUUID();
const B = randomUUID();
const DOCS = 30_000;

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)(
  "line policies on 30,000 documents",
  { timeout: 60_000 },
  () => {
    let owner: Sql;
    let invoiceId: string;
    let expenseId: string;

    /** Runs `text` in a scope of org A as opentab_app and returns its plan, executed. */
    async function explain(text: string): Promise<string[]> {
      const rows = await owner.begin(async (tx) => {
        await tx`select set_config('app.org_id', ${A}, true)`;
        await tx.unsafe("set local role opentab_app");
        return tx.unsafe(`explain (analyze, costs off) ${text}`);
      });
      return rows.map((r) => String(r["QUERY PLAN"]));
    }

    beforeAll(async () => {
      owner = createDb(process.env.DATABASE_URL!, { max: 1 }).$client;
      for (const [org, n] of [
        [A, DOCS],
        [B, DOCS / 10],
      ] as const) {
        await owner`insert into organisation (id, name, slug) values (${org}, 'Lines', ${`lines-${org}`}::text)`;
        await owner`insert into contact (id, org_id, display_name) values (${org}, ${org}, 'c')`;
        await owner`insert into invoice (org_id, contact_id, issue_date, contact_name, invoice_number)
        select ${org}::uuid, ${org}::uuid, date '2026-01-01' + (g % 360), 'c', 'I-' || g || '-' || ${org.slice(0, 8)}::text
        from generate_series(1, ${n}::int) g`;
        await owner`insert into invoice_item (invoice_id, name, sort_order, tax_rate, line_total)
        select i.id, 'l' || k, k, (k % 3) * 6, k * 10 from invoice i, generate_series(1, 5) k where i.org_id = ${org}`;
        await owner`insert into expense (org_id, expense_number, expense_date)
        select ${org}::uuid, 'E-' || g || '-' || ${org.slice(0, 8)}::text, date '2026-01-01' + (g % 360)
        from generate_series(1, ${n}::int) g`;
        await owner`insert into expense_item (expense_id, name, sort_order, tax_rate, line_total)
        select e.id, 'l' || k, k, (k % 3) * 6, k * 10 from expense e, generate_series(1, 5) k where e.org_id = ${org}`;
      }
      await owner.unsafe(
        "analyze invoice, invoice_item, expense, expense_item",
      );
      [{ id: invoiceId }] =
        await owner`select id from invoice where org_id = ${A} offset 777 limit 1`;
      [{ id: expenseId }] =
        await owner`select id from expense where org_id = ${A} offset 777 limit 1`;
    }, 240_000);

    afterAll(async () => {
      await owner`delete from invoice where org_id in (${A}, ${B})`;
      await owner`delete from expense where org_id in (${A}, ${B})`;
      await owner`delete from contact where org_id in (${A}, ${B})`;
      await owner`delete from organisation where id in (${A}, ${B})`;
      await owner.end({ timeout: 5 });
    }, 120_000);

    it("lists the lines of one document through the foreign-key index", async () => {
      for (const [table, fk, id] of [
        ["invoice_item", "invoice_id", () => invoiceId],
        ["expense_item", "expense_id", () => expenseId],
      ] as const) {
        const plan = await explain(
          `select * from ${table} where ${fk} = '${id()}' order by sort_order`,
        );
        console.log(`${table} of one document:\n${plan.join("\n")}`);
        const text = plan.join("\n");
        expect(text, table).toMatch(new RegExp(`${table}_${fk}_idx`));
        expect(text, table).not.toMatch(new RegExp(`Seq Scan on ${table}`));
      }
    });

    it("shows only the lines of the scope's organisation", async () => {
      const [{ n }] = await owner.begin(async (tx) => {
        await tx`select set_config('app.org_id', ${A}, true)`;
        await tx.unsafe("set local role opentab_app");
        return tx.unsafe("select count(*)::int as n from invoice_item");
      });
      expect(n).toBe(DOCS * 5);
    });

    it("logs the plans of the report queries", async () => {
      for (const text of [
        "select ii.tax_rate, sum(ii.line_total) from invoice i join invoice_item ii on ii.invoice_id = i.id where i.org_id = '" +
          A +
          "' and i.issue_date between '2026-01-01' and '2026-03-31' group by ii.tax_rate",
        "select ei.tax_rate, sum(ei.line_total) from expense e join expense_item ei on ei.expense_id = e.id where e.org_id = '" +
          A +
          "' group by ei.tax_rate",
      ]) {
        const started = Date.now();
        const plan = await explain(text);
        console.log(`${text}\n${plan.join("\n")}\n${Date.now() - started} ms`);
        expect(plan.length).toBeGreaterThan(0);
      }
    });
  },
);
