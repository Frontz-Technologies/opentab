import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getTableName, is, sql } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import { createTestDb } from "@opentab/db/test-utils";
import * as schema from "@opentab/db/schema";

vi.mock("@/lib/db", () => ({ db: {} }));

import { resetDemoOrg } from "../lib/demo/reset";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

/** Organisation tables the reset keeps on purpose, each with its reason. */
const KEPT: Record<string, string> = {
  org_membership: "the people of the demo organisation stay",
  job_outbox: "the queued file deletions of the reset itself",
  audit_event: "the record of what happened is not wiped",
  activities: "the record of what happened is not wiped",
  ai_usage: "the usage record is not wiped",
  idempotency_key: "a retry guard, expires by itself",
};

/** Columns a check constraint limits to a list: the first allowed value, read from the migrations. */
function allowedValues(): Record<string, Record<string, string>> {
  const dir = join(__dirname, "../../../packages/db/migrations");
  const found: Record<string, Record<string, string>> = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const m of text.matchAll(
      /CHECK \("(\w+)"\."(\w+)" in \('([^']+)'/gi,
    )) {
      (found[m[1]!] ??= {})[m[2]!] = m[3]!;
    }
  }
  return found;
}

function orgTables(): PgTable[] {
  return Object.values(schema as Record<string, unknown>).filter(
    (value): value is PgTable =>
      is(value, PgTable) &&
      getTableConfig(value).columns.some((c) => c.name === "org_id"),
  );
}

describe("resetting the demo organisation, table by table", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let orgId: string;
  const ids = new Map<string, string>();

  /** One row in `table`, with its parents first; returns its id. */
  async function insertRow(table: PgTable): Promise<string> {
    const name = getTableName(table);
    const known = ids.get(name);
    if (known) return known;
    const cfg = getTableConfig(table);
    const values: Record<string, unknown> = {};
    for (const fk of cfg.foreignKeys) {
      const ref = fk.reference();
      const parent = ref.foreignTable as PgTable;
      const parentName = getTableName(parent);
      for (const col of ref.columns) {
        if (parentName === "organisation") values[col.name] = orgId;
        else if (parentName === "user") values[col.name] = "every-table-user";
        else values[col.name] = await insertRow(parent);
      }
    }
    Object.assign(values, allowedValues()[name]);
    for (const col of cfg.columns) {
      if (col.name in values) continue;
      if (col.name === "org_id") values[col.name] = orgId;
      else if (col.hasDefault || !col.notNull) continue;
      else if (col.columnType === "PgUUID") values[col.name] = randomUUID();
      else if (/Date/.test(col.columnType)) values[col.name] = "2026-01-01";
      else if (/Numeric/.test(col.columnType)) values[col.name] = "1";
      else if (col.dataType === "string") {
        const choices = (col as { enumValues?: string[] }).enumValues;
        values[col.name] = choices?.[0] ?? "x1";
      } else if (col.dataType === "number") values[col.name] = 1;
      else if (col.dataType === "boolean") values[col.name] = false;
      else if (col.dataType === "date") values[col.name] = new Date();
      else if (col.dataType === "json") values[col.name] = {};
      else throw new Error(`no value for ${name}.${col.name}`);
    }
    // Object keys are column names; drizzle wants the property names.
    const byProperty: Record<string, unknown> = {};
    for (const [prop, col] of Object.entries(
      (table as unknown as Record<string, { name?: string }>) ?? {},
    )) {
      if (col && typeof col === "object" && col.name && col.name in values) {
        byProperty[prop] = values[col.name];
      }
    }
    const [row] = await db
      .insert(table)
      .values(byProperty as never)
      .returning();
    const key =
      cfg.primaryKeys[0]?.columns[0] ?? cfg.columns.find((c) => c.primary);
    const id = String(
      (row as Record<string, unknown>)[
        Object.entries(
          table as unknown as Record<string, { name?: string }>,
        ).find(([, c]) => c?.name === key?.name)?.[0] ?? "id"
      ],
    );
    ids.set(name, id);
    return id;
  }

  async function count(table: PgTable): Promise<number> {
    const name = getTableName(table);
    const res = (await db.execute(
      sql.raw(
        `select count(*)::int as n from "${name}" where org_id = '${orgId}'`,
      ),
    )) as unknown as { rows: { n: number }[] };
    return res.rows[0]!.n;
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
    await db.insert(schema.users).values({
      id: "every-table-user",
      email: "every-table@example.com",
      name: "Demo",
      isDemo: true,
    });
    const [row] = await db
      .insert(schema.organisations)
      .values({ name: "x", slug: "every-table", isDemo: true })
      .returning();
    orgId = row!.id;
  });
  afterAll(async () => teardown());

  it("finds the organisation tables from the schema", () => {
    expect(orgTables().length).toBeGreaterThan(15);
  });

  it("gives a row in every organisation table, resets, and keeps only what is listed", async () => {
    const tables = orgTables();
    for (const table of tables) await insertRow(table);
    for (const table of tables) {
      expect(await count(table), getTableName(table)).toBeGreaterThan(0);
    }

    await resetDemoOrg(db as never, orgId);

    const left: string[] = [];
    for (const table of tables) {
      const name = getTableName(table);
      if (name in KEPT) continue;
      const n = await count(table);
      // The demo data is put back by the reset: a table it fills holds
      // rows again, but not the one made here.
      const mine = ids.get(name);
      if (mine === undefined) continue;
      const res = (await db.execute(
        sql.raw(
          `select count(*)::int as n from "${name}" where id = '${mine}'`,
        ),
      )) as unknown as { rows: { n: number }[] };
      if (res.rows[0]!.n > 0) left.push(`${name} (${n})`);
    }
    expect(left, "tables the reset leaves a visitor's row in").toEqual([]);
  });

  it("lists only tables that exist", () => {
    const names = new Set(orgTables().map((t) => getTableName(t)));
    for (const name of Object.keys(KEPT)) expect(names, name).toContain(name);
  });
});
