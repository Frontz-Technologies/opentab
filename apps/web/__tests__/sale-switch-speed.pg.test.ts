/**
 * Speed of the reads over 5,000 issued invoices and 500 linked credit notes on
 * real PostgreSQL: it runs only when TENANCY_PG=1 and DATABASE_URL points at
 * a migrated database; CI fails it there when TENANCY_PG is missing.
 */
import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { inArray, sql } from "drizzle-orm";
import {
  contacts,
  documentLinks,
  documents,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { buildContext, execute } from "@/lib/capabilities";
import {
  getOutstanding,
  getRevenue,
  getVatPosition,
  listOutstandingInvoices,
} from "@/lib/reports";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

const createdOrgs: string[] = [];

async function timed<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - started };
}

describe.skipIf(!enabled)("sale switch speed (real PostgreSQL)", () => {
  afterAll(async () => {
    if (createdOrgs.length === 0) return;
    await db
      .delete(documentLinks)
      .where(inArray(documentLinks.orgId, createdOrgs));
    await db.delete(documents).where(inArray(documents.orgId, createdOrgs));
    await db.delete(contacts).where(inArray(contacts.orgId, createdOrgs));
    await db
      .delete(organisations)
      .where(inArray(organisations.id, createdOrgs));
  });

  it("the list, the search, the dashboard, the VAT month and the unpaid list are fast over 5,000 invoices and the figures are right", async () => {
    const slug = `sale-switch-speed-${randomUUID()}`;
    const [org] = await db
      .insert(organisations)
      .values({ name: slug, slug, countryCode: "GR" })
      .returning({ id: organisations.id });
    const orgId = org.id;
    createdOrgs.push(orgId);

    await db.execute(sql`
      insert into contact (org_id, display_name)
      select ${orgId}, 'Client ' || lpad(n::text, 3, '0')
      from generate_series(0, 499) as n
    `);

    await db.execute(sql`
      with c as (
        select id, display_name, row_number() over (order by display_name) as rn
        from contact
        where org_id = ${orgId}
      )
      insert into document (
        org_id, kind, direction, type_code, origin, issuer, status,
        contact_id, counterparty_name, issue_date, due_date,
        currency_code, exchange_rate, amounts_mode,
        line_net_total, tax_exclusive_total, vat_total, tax_inclusive_total,
        payable_total, paid_total, number
      )
      select ${orgId}, 'invoice', 'sale', '380', 'manual', 'opentab', 'issued',
        c.id, c.display_name,
        make_date(2026, (i % 12) + 1, 1 + (i % 28)),
        make_date(2026, (i % 12) + 1, 1 + (i % 28)) + 30,
        'EUR', 1, 'recorded',
        100.00, 100.00, 24.00, 124.00, 124.00, 0.00,
        'INV-' || lpad(i::text, 5, '0')
      from generate_series(0, 4999) as g(i)
      join c on c.rn = (i % 500) + 1
    `);

    await db.execute(sql`
      with c as (
        select id, display_name, row_number() over (order by display_name) as rn
        from contact
        where org_id = ${orgId}
      )
      insert into document (
        org_id, kind, direction, type_code, origin, issuer, status,
        contact_id, counterparty_name, issue_date, due_date,
        currency_code, exchange_rate, amounts_mode,
        line_net_total, tax_exclusive_total, vat_total, tax_inclusive_total,
        payable_total, paid_total, number, reason
      )
      select ${orgId}, 'credit_note', 'sale', '381', 'manual', 'opentab', 'issued',
        c.id, c.display_name,
        make_date(2026, (i % 12) + 1, 1 + (i % 28)),
        null,
        'EUR', 1, 'recorded',
        10.00, 10.00, 2.40, 12.40, 12.40, 0.00,
        'CN-' || lpad(i::text, 5, '0'), 'correction'
      from generate_series(0, 499) as g(i)
      join c on c.rn = i + 1
    `);

    await db.execute(sql`
      insert into document_line (org_id, document_id, position, name, quantity, unit_price, net_amount)
      select d.org_id, d.id, 1, 'Service', 1,
        case when d.kind = 'invoice' then 100.00 else 10.00 end,
        case when d.kind = 'invoice' then 100.00 else 10.00 end
      from document d
      where d.org_id = ${orgId} and d.kind in ('invoice', 'credit_note')
    `);

    await db.execute(sql`
      insert into document_line_tax (org_id, document_id, line_id, tax_type, category_code, rate, base_amount, amount)
      select l.org_id, l.document_id, l.id, 'vat', 'S', 24.0000, l.net_amount, l.net_amount * 0.24
      from document_line l
      join document d on d.org_id = l.org_id and d.id = l.document_id
      where d.org_id = ${orgId}
    `);

    await db.execute(sql`
      insert into document_link (org_id, from_document_id, to_document_id, type, amount)
      select cn.org_id, cn.id, inv.id, 'credits', 12.40
      from document cn
      join document inv
        on inv.org_id = cn.org_id and inv.kind = 'invoice'
        and inv.number = 'INV-' || substring(cn.number from 4)
      where cn.org_id = ${orgId} and cn.kind = 'credit_note'
    `);

    // TEMPORARY diagnostics, removed before review.
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const dialect = new PgDialect();
    const raw = (await import("@opentab/db")).createDb(
      process.env.DATABASE_URL!,
    );
    for (const analyzed of [false, true]) {
      if (analyzed)
        await db.execute(
          sql`analyze document, document_link, document_line, document_line_tax, contact`,
        );
      for (const jit of ["on", "off"]) {
        const explain = {
          execute: (q: Parameters<typeof db.execute>[0]) =>
            db.transaction(async (tx) => {
              await tx.execute(sql.raw(`set local jit = ${jit}`));
              const s = dialect.sqlToQuery(q as never);
              const rows = (await raw.$client.begin(async (c) => {
                await c.unsafe(`set local jit = ${jit}`);
                return c.unsafe(
                  "explain (analyze) " + s.sql,
                  s.params as never[],
                );
              })) as unknown as Record<string, string>[];
              const plan = rows.map((r) => r["QUERY PLAN"]);
              const jitAt = plan.findIndex((l) => l.startsWith("JIT:"));
              console.log(
                [`DIAG analyzed=${analyzed} jit=${jit}`, plan[0]]
                  .concat(plan.slice(jitAt < 0 ? -2 : jitAt))
                  .join("\nDIAG "),
              );
              return tx.execute(q);
            }),
        };
        for (const read of [
          () =>
            getRevenue(
              orgId,
              new Date("2026-01-01"),
              new Date("2026-12-31"),
              explain as never,
            ),
          () => getOutstanding(orgId, explain as never),
        ])
          await read();
      }
    }

    const today = "2026-12-30";
    const ctx = buildContext({
      principal: { orgId, userId: randomUUID(), role: "owner", demo: false },
      countryCode: "GR",
      baseCurrency: "EUR",
      locale: "el",
      db,
    });
    const lastPage =
      (Math.ceil(5000 / DEFAULT_PAGE_SIZE) - 1) * DEFAULT_PAGE_SIZE;

    const first = await timed(() =>
      execute(
        "search_invoices",
        { limit: DEFAULT_PAGE_SIZE, offset: 0, today },
        ctx,
      ),
    );
    expect(first.value.ok, JSON.stringify(first.value)).toBe(true);
    if (!first.value.ok) return;
    expect(first.value.data.total).toBe(5000);
    expect(first.ms).toBeLessThan(2000);

    const last = await timed(() =>
      execute(
        "search_invoices",
        { limit: DEFAULT_PAGE_SIZE, offset: lastPage, today },
        ctx,
      ),
    );
    expect(last.value.ok, JSON.stringify(last.value)).toBe(true);
    if (!last.value.ok) return;
    expect(last.value.data.total).toBe(5000);
    expect(last.ms).toBeLessThan(2000);

    const byName = await timed(() =>
      execute(
        "search_invoices",
        { query: "Client 007", limit: DEFAULT_PAGE_SIZE, offset: 0, today },
        ctx,
      ),
    );
    expect(byName.value.ok, JSON.stringify(byName.value)).toBe(true);
    if (!byName.value.ok) return;
    expect(byName.value.data.total).toBe(10);
    expect(byName.ms).toBeLessThan(2000);

    const revenue = await timed(() =>
      getRevenue(orgId, new Date("2026-01-01"), new Date("2026-12-31"), db),
    );
    expect(revenue.value.total).toBe(495000);
    expect(revenue.ms).toBeLessThan(2000);

    const outstanding = await timed(() => getOutstanding(orgId, db));
    expect(outstanding.value.total).toBe(613800);
    expect(outstanding.ms).toBeLessThan(2000);

    const vat = await timed(() =>
      getVatPosition(
        orgId,
        new Date("2026-01-01"),
        new Date("2026-01-31"),
        new Map(),
        db,
      ),
    );
    expect(vat.ms).toBeLessThan(2000);

    const unpaid = await timed(() =>
      listOutstandingInvoices(
        orgId,
        { today, filter: "all", limit: DEFAULT_PAGE_SIZE, offset: 0 },
        db,
      ),
    );
    expect(unpaid.ms).toBeLessThan(2000);

    // With statistics the estimated cost of the revenue query is large enough
    // for PostgreSQL to compile it, which takes seconds: the app turns JIT off.
    await db.execute(sql`analyze document, document_link`);
    const analyzed = await timed(() =>
      getRevenue(orgId, new Date("2026-01-01"), new Date("2026-12-31"), db),
    );
    expect(analyzed.value.total).toBe(495000);
    expect(analyzed.ms).toBeLessThan(2000);
  }, 120_000);
});
