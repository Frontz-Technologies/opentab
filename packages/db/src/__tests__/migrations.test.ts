import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import { applyAccess } from "../../scripts/access.mjs";

const migrationsFolder = join(__dirname, "..", "..", "migrations");

type Entry = { idx: number; when: number; tag: string };
const journal: { entries: Entry[] } = JSON.parse(
  readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
);

// The contact tax columns were dropped after main's head: the records are
// compared without them.
const CONTACTS =
  "select to_jsonb(c) - 'vat_number' - 'tax_office' - 'ar_gemi' as contact from contact c order by id";

describe("migrations", () => {
  it("journal `when` rises strictly from entry to entry", () => {
    // The migrator silently skips a migration whose `when` is not later than
    // the newest one already applied, so a deploy would lose that schema change.
    journal.entries.forEach((entry, i) => {
      if (i === 0) return;
      const prev = journal.entries[i - 1];
      expect(
        entry.when,
        `${entry.tag} has a \`when\` that is not later than ${prev.tag}. ` +
          "Take main's files in packages/db/migrations/meta, delete your migration " +
          "and run `pnpm db:generate` again on top of main.",
      ).toBeGreaterThan(prev.when);
    });
  });

  it("every journal entry has its SQL file and snapshot", () => {
    for (const entry of journal.entries) {
      // drizzle-kit names the snapshot after the tag's prefix: 0014 or a timestamp.
      const snapshot = `${entry.tag.split("_")[0]}_snapshot.json`;
      expect(
        existsSync(join(migrationsFolder, `${entry.tag}.sql`)),
        `${entry.tag}.sql`,
      ).toBe(true);
      expect(
        existsSync(join(migrationsFolder, "meta", snapshot)),
        snapshot,
      ).toBe(true);
    }
  });

  it("runs every migration from an empty database", async () => {
    const client = new PGlite();
    try {
      await migrate(drizzle(client), { migrationsFolder });
      const { rows } = await client.query<{ n: number }>(
        "select count(*)::int as n from drizzle.__drizzle_migrations",
      );
      expect(rows[0].n).toBe(journal.entries.length);
    } finally {
      await client.close();
    }
  }, 60_000);

  it("new migrations are named with a timestamp", () => {
    // Two branches that each take the next number clash; timestamps do not.
    const config = readFileSync(
      join(__dirname, "..", "..", "drizzle.config.ts"),
      "utf8",
    );
    expect(config).toMatch(/prefix:\s*"timestamp"/);
  });

  it("a database that is behind gets only the newer migrations", async () => {
    const behindFolder = mkdtempSync(join(tmpdir(), "migrations-behind-"));
    const client = new PGlite();
    const count = async () => {
      const { rows } = await client.query<{ n: number }>(
        "select count(*)::int as n from drizzle.__drizzle_migrations",
      );
      return rows[0].n;
    };
    try {
      cpSync(migrationsFolder, behindFolder, { recursive: true });
      writeFileSync(
        join(behindFolder, "meta", "_journal.json"),
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, -1) }),
      );
      await migrate(drizzle(client), { migrationsFolder: behindFolder });
      expect(await count()).toBe(journal.entries.length - 1);

      await migrate(drizzle(client), { migrationsFolder });
      expect(await count()).toBe(journal.entries.length);

      await migrate(drizzle(client), { migrationsFolder });
      expect(await count()).toBe(journal.entries.length);
    } finally {
      await client.close();
      rmSync(behindFolder, { recursive: true, force: true });
    }
  }, 60_000);

  it("the demo mark goes only to the user of a demo organisation", async () => {
    const behindFolder = mkdtempSync(join(tmpdir(), "migrations-demo-"));
    const client = new PGlite();
    try {
      cpSync(migrationsFolder, behindFolder, { recursive: true });
      writeFileSync(
        join(behindFolder, "meta", "_journal.json"),
        JSON.stringify({
          ...journal,
          entries: journal.entries.slice(
            0,
            journal.entries.findIndex((e) => e.tag.endsWith("_user_is_demo")),
          ),
        }),
      );
      await migrate(drizzle(client), { migrationsFolder: behindFolder });
      // A populated database: the demo user, and a real person at that
      // address spelled differently, and another user.
      await client.exec(`
        INSERT INTO "user" (id, email, name) VALUES
          ('u-demo', 'demo@opentab.dev', 'Demo'),
          ('u-real', 'Demo@OpenTab.dev', 'Real'),
          ('u-other', 'other@example.com', 'Other');
        INSERT INTO "organisation" (id, name, slug, is_demo, default_currency, country_code) VALUES
          ('00000000-0000-0000-0000-000000000001', 'Demo Co', 'demo-co', true, 'EUR', 'CH'),
          ('00000000-0000-0000-0000-000000000002', 'Real Co', 'real-co', false, 'EUR', 'CH'),
          ('00000000-0000-0000-0000-000000000003', 'Other Co', 'other-co', false, 'EUR', 'CH');
        INSERT INTO org_membership (user_id, org_id) VALUES
          ('u-demo', '00000000-0000-0000-0000-000000000001'),
          ('u-real', '00000000-0000-0000-0000-000000000002'),
          ('u-other', '00000000-0000-0000-0000-000000000003');
      `);
      await migrate(drizzle(client), { migrationsFolder });
      const { rows } = await client.query<{ id: string; is_demo: boolean }>(
        'select id, is_demo from "user" order by id',
      );
      expect(rows).toEqual([
        { id: "u-demo", is_demo: true },
        { id: "u-other", is_demo: false },
        { id: "u-real", is_demo: false },
      ]);
    } finally {
      await client.close();
      rmSync(behindFolder, { recursive: true, force: true });
    }
  }, 60_000);

  it("a database that was not reset is refused and keeps its old schema", async () => {
    // What an install made before the squash looks like: its tables exist and its
    // history holds an older migration. The baseline must fail loudly and roll back.
    const client = new PGlite();
    try {
      await client.exec(`
        CREATE TABLE "user" ("id" text PRIMARY KEY);
        CREATE SCHEMA drizzle;
        CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
        INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('legacy', 1);
      `);
      const failure = await migrate(drizzle(client), { migrationsFolder }).then(
        () => undefined,
        (error: Error) => error,
      );
      // drizzle wraps the Postgres error: the reason is on `cause`.
      expect(String((failure?.cause as Error | undefined)?.message)).toMatch(
        /already exists/,
      );

      const { rows } = await client.query<{ table_name: string }>(
        "select table_name from information_schema.tables where table_schema = 'public'",
      );
      expect(rows.map((r) => r.table_name)).toEqual(["user"]);

      // The baseline starts with CREATE TYPE: those roll back with the tables.
      const types = await client.query(
        "select typname from pg_type where typname = 'contact_classification'",
      );
      expect(types.rows).toEqual([]);
    } finally {
      await client.close();
    }
  }, 60_000);

  it("a populated database at main's head keeps every record when ai_usage is added", async () => {
    // Main's head is the first three journal entries (baseline, seed, roles).
    const headFolder = mkdtempSync(join(tmpdir(), "migrations-head-"));
    const client = new PGlite();
    const orgA = "11111111-1111-4111-8111-111111111111";
    const orgB = "22222222-2222-4222-8222-222222222222";
    const count = async (table: string) => {
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from ${table}`,
      );
      return rows[0].n;
    };
    const insertUsage = (org: string) =>
      client.query(
        "insert into ai_usage (org_id, feature, provider, model, key_source, status) " +
          `values ('${org}', 'chat', 'openai', 'm', 'deployment', 'ok')`,
      );
    // What db-sync runs after the migrations.
    const access = () =>
      client.transaction((tx) =>
        applyAccess(
          async (text) => (await tx.query<Record<string, unknown>>(text)).rows,
          {
            warn: (m) => {
              throw new Error(m);
            },
          },
        ),
      );
    try {
      cpSync(migrationsFolder, headFolder, { recursive: true });
      writeFileSync(
        join(headFolder, "meta", "_journal.json"),
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, 3) }),
      );
      await migrate(drizzle(client), { migrationsFolder: headFolder });
      // No rights script here: it names tables the head does not have yet.

      await client.query(
        "insert into organisation (id, name, slug, default_currency, country_code) values " +
          `('${orgA}', 'Alpha', 'alpha', 'EUR', 'CH'), ('${orgB}', 'Beta', 'beta', 'EUR', 'CH')`,
      );
      await client.query(
        "insert into contact (id, org_id, display_name) values " +
          `('33333333-3333-4333-8333-333333333331', '${orgA}', 'Ann'), ` +
          `('33333333-3333-4333-8333-333333333332', '${orgA}', 'Andy'), ` +
          `('33333333-3333-4333-8333-333333333333', '${orgB}', 'Bob')`,
      );
      await client.query(
        "insert into product (id, org_id, name) values " +
          `('44444444-4444-4444-8444-444444444441', '${orgA}', 'Thing')`,
      );
      const before = {
        organisation: (
          await client.query("select * from organisation order by id")
        ).rows,
        contact: (await client.query(CONTACTS)).rows,
        product: (await client.query("select * from product order by id")).rows,
      };
      const absent = await client.query<{ gone: boolean }>(
        "select to_regclass('public.ai_usage') is null as gone",
      );
      expect(absent.rows[0].gone).toBe(true);

      await migrate(drizzle(client), { migrationsFolder });
      await access();

      expect(
        (await client.query("select * from organisation order by id")).rows,
      ).toEqual(before.organisation);
      expect((await client.query(CONTACTS)).rows).toEqual(before.contact);
      expect(
        (await client.query("select * from product order by id")).rows,
      ).toEqual(before.product);
      expect(await count("drizzle.__drizzle_migrations")).toBe(
        journal.entries.length,
      );

      // The app role gets the table from the rights script and sees only its org.
      await client.query("SET ROLE opentab_app");
      await client.query(`select set_config('app.org_id', '${orgA}', false)`);
      await insertUsage(orgA);
      expect(await count("ai_usage")).toBe(1);
      await expect(insertUsage(orgB)).rejects.toThrow();
      await client.query(`select set_config('app.org_id', '${orgB}', false)`);
      expect(await count("ai_usage")).toBe(0);
      await client.query("RESET ROLE");
    } finally {
      await client.close();
      rmSync(headFolder, { recursive: true, force: true });
    }
  }, 60_000);

  it("a populated database at main's head keeps every record when audit_event and idempotency_key are added", async () => {
    // The entry before audit_events is the head the tables are added to.
    const at = journal.entries.findIndex((e) =>
      e.tag.endsWith("_audit_events"),
    );
    expect(at, "no audit_events migration in the journal").toBeGreaterThan(0);
    const headFolder = mkdtempSync(join(tmpdir(), "migrations-head-audit-"));
    const client = new PGlite();
    const org = "11111111-1111-4111-8111-111111111111";
    const rows = async (text: string) =>
      (await client.query<Record<string, unknown>>(text)).rows;
    const access = () =>
      client.transaction((tx) =>
        applyAccess(
          async (text) => (await tx.query<Record<string, unknown>>(text)).rows,
          {
            warn: (m) => {
              throw new Error(m);
            },
          },
        ),
      );
    try {
      cpSync(migrationsFolder, headFolder, { recursive: true });
      writeFileSync(
        join(headFolder, "meta", "_journal.json"),
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }),
      );
      await migrate(drizzle(client), { migrationsFolder: headFolder });
      // No rights script here: it names tables the head does not have yet.
      await client.query(
        `insert into organisation (id, name, slug, default_currency, country_code) values ('${org}', 'Alpha', 'alpha', 'EUR', 'CH')`,
      );
      await client.query(
        `insert into contact (org_id, display_name) values ('${org}', 'Ann')`,
      );
      const before = {
        organisation: await rows("select * from organisation order by id"),
        contact: await rows(CONTACTS),
      };
      expect(
        (
          await rows("select to_regclass('public.audit_event') is null as gone")
        )[0].gone,
      ).toBe(true);

      await migrate(drizzle(client), { migrationsFolder });
      await access();

      expect(await rows("select * from organisation order by id")).toEqual(
        before.organisation,
      );
      expect(await rows(CONTACTS)).toEqual(before.contact);
      for (const table of ["audit_event", "idempotency_key"]) {
        expect(
          (await rows(`select count(*)::int as n from ${table}`))[0].n,
          table,
        ).toBe(0);
      }
    } finally {
      await client.close();
      rmSync(headFolder, { recursive: true, force: true });
    }
  }, 60_000);
});
