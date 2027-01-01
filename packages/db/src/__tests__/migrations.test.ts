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
    const newerFolder = mkdtempSync(join(tmpdir(), "migrations-newer-"));
    const client = new PGlite();
    const count = async () => {
      const { rows } = await client.query<{ n: number }>(
        "select count(*)::int as n from drizzle.__drizzle_migrations",
      );
      return rows[0].n;
    };
    try {
      cpSync(migrationsFolder, newerFolder, { recursive: true });
      const last = journal.entries[journal.entries.length - 1];
      const extra = {
        ...last,
        idx: last.idx + 1,
        when: last.when + 1,
        tag: "99999999999999_newer",
      };
      writeFileSync(
        join(newerFolder, "meta", "_journal.json"),
        JSON.stringify({ ...journal, entries: [...journal.entries, extra] }),
      );
      writeFileSync(
        join(newerFolder, `${extra.tag}.sql`),
        'CREATE TABLE "newer" ("id" integer);',
      );
      await migrate(drizzle(client), { migrationsFolder });
      expect(await count()).toBe(journal.entries.length);

      await migrate(drizzle(client), { migrationsFolder: newerFolder });
      expect(await count()).toBe(journal.entries.length + 1);
      const { rows } = await client.query<{ there: boolean }>(
        "select to_regclass('public.newer') is not null as there",
      );
      expect(rows[0].there).toBe(true);

      await migrate(drizzle(client), { migrationsFolder: newerFolder });
      expect(await count()).toBe(journal.entries.length + 1);
    } finally {
      await client.close();
      rmSync(newerFolder, { recursive: true, force: true });
    }
  }, 60_000);

  it("a migration that fails halfway rolls back whole", async () => {
    const failingFolder = mkdtempSync(join(tmpdir(), "migrations-failing-"));
    const client = new PGlite();
    const count = async () => {
      const { rows } = await client.query<{ n: number }>(
        "select count(*)::int as n from drizzle.__drizzle_migrations",
      );
      return rows[0].n;
    };
    try {
      cpSync(migrationsFolder, failingFolder, { recursive: true });
      const last = journal.entries[journal.entries.length - 1];
      const extra = {
        ...last,
        idx: last.idx + 1,
        when: last.when + 1,
        tag: "99999999999999_fails",
      };
      writeFileSync(
        join(failingFolder, "meta", "_journal.json"),
        JSON.stringify({ ...journal, entries: [...journal.entries, extra] }),
      );
      writeFileSync(
        join(failingFolder, `${extra.tag}.sql`),
        'CREATE TABLE "half_done" ("id" integer);--> statement-breakpoint\nSELECT 1/0;',
      );
      await migrate(drizzle(client), { migrationsFolder });

      await expect(
        migrate(drizzle(client), { migrationsFolder: failingFolder }),
      ).rejects.toThrow();

      const { rows } = await client.query<{ gone: boolean }>(
        "select to_regclass('public.half_done') is null as gone",
      );
      expect(rows[0].gone).toBe(true);
      expect(await count()).toBe(journal.entries.length);
    } finally {
      await client.close();
      rmSync(failingFolder, { recursive: true, force: true });
    }
  }, 60_000);
});
