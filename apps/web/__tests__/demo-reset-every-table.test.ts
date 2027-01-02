import { randomUUID } from "node:crypto";
import { numberColumns } from "@/lib/books";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getTableName, is, sql } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import {
  asRole,
  createTestDb,
  resetRole,
  testOrg,
} from "@opentab/db/test-utils";
import * as schema from "@opentab/db/schema";

vi.mock("@/lib/db", () => ({ db: {} }));

import { resetDemoOrg } from "../lib/demo/reset";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

/** Organisation tables the reset keeps on purpose, each with its reason. */
const KEPT: Record<string, string> = {
  org_membership: "the people of the demo organisation stay",
  job_outbox: "the queued file deletions of the reset itself",
  audit_event: "the record of what happened is not wiped",
  ai_usage: "the usage record is not wiped",
  idempotency_key: "a retry guard, expires by itself",
};

/**
 * Values that a table's check constraints need and the generic fill cannot guess,
 * set after the foreign keys. A null clears a column a check wants empty.
 */
const ROW_VALUES: Record<string, Record<string, unknown>> = {
  document_series: { kind: "invoice" },
  // An MCP proposal has no thread, so no thread delete reaches it by cascade.
  proposal: {
    channel: "mcp",
    actor_kind: "mcp_client",
    mcp_client_id: "client-1",
    thread_id: null,
  },
  // An invoice issued by the organisation from a series, for a contact.
  document: {
    kind: "invoice",
    direction: "sale",
    type_code: "380",
    origin: "manual",
    issuer: "opentab",
    status: "issued",
    number: "INV-1",
    number_key: "INV1",
    currency_code: "EUR",
    exchange_rate: "1",
    category_id: null,
  },
  // A contact identifier: a known scheme.
  contact_identifier: { scheme: "vat" },
  // An inbox item: a kind that agrees with its direction.
  inbox_item: { kind: "bill", direction: "purchase", status: 3 },
  // A stored file: a lower-case hash.
  file: { sha256: "a".repeat(64) },
  // A payment in the base currency, saved by itself for one document: its link
  // to that document must not stop the reset (a manual one has none).
  payment: { currency_code: "EUR", origin: "record" },
  // VAT category Z: rate and amount are zero.
  document_line_tax: { category_code: "Z", rate: "0", amount: "0" },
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
  const rows = new Map<string, Record<string, unknown>>();

  /** The property of the table object that holds each column name. */
  function propertyOf(table: PgTable): Map<string, string> {
    const found = new Map<string, string>();
    for (const [prop, col] of Object.entries(
      table as unknown as Record<string, { name?: string }>,
    )) {
      if (col && typeof col === "object" && col.name) found.set(col.name, prop);
    }
    return found;
  }

  /** A second document of the organisation, for a link between two. */
  async function anotherDocument(): Promise<string> {
    const first = rows.get("document")!;
    const [row] = await db
      .insert(schema.documents)
      .values({
        ...(first as typeof schema.documents.$inferInsert),
        id: undefined,
        ...numberColumns("INV-2"),
      })
      .returning();
    return row!.id;
  }

  /** One row in `table`, with its parents first; returns its column values by column name. */
  async function insertRow(table: PgTable): Promise<Record<string, unknown>> {
    const name = getTableName(table);
    const props = propertyOf(table);
    const known = rows.get(name);
    if (known) {
      return Object.fromEntries(
        [...props].map(([col, prop]) => [col, known[prop]]),
      );
    }
    const cfg = getTableConfig(table);
    const values: Record<string, unknown> = {};
    for (const fk of cfg.foreignKeys) {
      const ref = fk.reference();
      const parent = ref.foreignTable as PgTable;
      const parentName = getTableName(parent);
      const parentRow =
        parentName === "organisation" || parentName === "user"
          ? undefined
          : await insertRow(parent);
      ref.columns.forEach((col, i) => {
        const target = ref.foreignColumns[i]!.name;
        if (parentName === "organisation") values[col.name] = orgId;
        else if (parentName === "user") values[col.name] = "every-table-user";
        else values[col.name] = parentRow![target];
      });
    }
    Object.assign(values, allowedValues()[name], ROW_VALUES[name]);
    if (name === "document_link")
      values.to_document_id = await anotherDocument();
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
    for (const [colName, prop] of props) {
      if (colName in values) byProperty[prop] = values[colName];
    }
    const [row] = await db
      .insert(table)
      .values(byProperty as never)
      .returning();
    rows.set(name, row as Record<string, unknown>);
    const byColumn = Object.fromEntries(
      [...props].map(([col, prop]) => [
        col,
        (row as Record<string, unknown>)[prop],
      ]),
    );
    ids.set(name, String(byColumn.id ?? ""));
    return byColumn;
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
      .values(testOrg({ name: "x", slug: "every-table", isDemo: true }))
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

    // As in the app: the runtime role, bound to the organisation, row-level security on.
    await db.execute(sql`select set_config('app.org_id', ${orgId}, false)`);
    await asRole(db, "opentab_app");
    try {
      await resetDemoOrg(db as never, orgId);
    } finally {
      await resetRole(db);
    }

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
