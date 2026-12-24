/**
 * Races of the lib/books writers on a real PostgreSQL. Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database owned by a superuser; CI fails the file when
 * TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { allocateNumber, saveDocumentContent } from "@/lib/books";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("lib/books writers race (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  const org = randomUUID();

  /** One transaction as opentab_app inside the organisation. */
  const asApp = <T>(fn: (tx: Db) => Promise<T>) =>
    owner.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${org}, true), set_config('app.user_id', '', true)`,
      );
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx as unknown as Db);
    });

  async function draftInvoice(): Promise<string> {
    const contact = randomUUID();
    const id = randomUUID();
    await owner.$client.unsafe(
      `insert into contact (id, org_id, display_name) values ('${contact}', '${org}', 'C')`,
    );
    await owner.$client.unsafe(
      `insert into document (id, org_id, kind, direction, origin, issuer, status, type_code, contact_id, issue_date, currency_code, exchange_rate)
       values ('${id}', '${org}', 'invoice', 'sale', 'manual', 'opentab', 'draft', '380', '${contact}', '2026-02-10', 'EUR', 1)`,
    );
    return id;
  }

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 8 });
    await owner.$client.unsafe(
      `insert into organisation (id, name, slug) values ('${org}', 'Race', 'x-${org}')`,
    );
  });
  afterAll(async () => {
    for (const table of ["document_line_tax", "document_line", "document"]) {
      await owner.$client.unsafe(
        `delete from ${table} where org_id = '${org}'`,
      );
    }
    await owner.$client.unsafe(
      `delete from document_series where org_id = '${org}'`,
    );
    await owner.$client.unsafe(`delete from contact where org_id = '${org}'`);
    await owner.$client.unsafe(`delete from organisation where id = '${org}'`);
    await owner.$client.end();
  });

  it("two numbers at once are different and have no gap", async () => {
    const numbers = await Promise.all(
      Array.from({ length: 10 }, () =>
        asApp((tx) => allocateNumber(tx, org, "invoice")),
      ),
    );
    const set = new Set(numbers.map((n) => n.number));
    expect(set.size).toBe(10);
    expect([...set].sort()[9]).toBe("INV-0010");
  });

  it("two edits at once leave the lines of one of them and matching totals", async () => {
    const id = await draftInvoice();
    const edit = (name: string, count: number) =>
      asApp((tx) =>
        saveDocumentContent(tx, {
          orgId: org,
          documentId: id,
          content: {
            mode: "computed",
            lines: Array.from({ length: count }, () => ({
              name,
              quantity: "1",
              unitPrice: "10.00",
              taxes: [
                { taxType: "vat" as const, categoryCode: "S", rate: "24" },
              ],
            })),
          },
        }),
      );
    await Promise.all([edit("A", 3), edit("B", 5)]);
    const rows = await owner.$client.unsafe(
      `select name, count(*)::int as n from document_line where document_id = '${id}' group by name`,
    );
    expect(rows).toHaveLength(1);
    const [doc] = await owner.$client.unsafe(
      `select line_net_total::text as net from document where id = '${id}'`,
    );
    expect(doc.net).toBe(`${rows[0].n * 10}.00`);
  });
});
