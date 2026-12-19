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

const migrationsFolder = join(__dirname, "..", "..", "migrations");

type Entry = { idx: number; when: number; tag: string };
const journal: { entries: Entry[] } = JSON.parse(
  readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
);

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
});
