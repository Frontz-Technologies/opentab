import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const { statements, refuse } = vi.hoisted(() => ({
  statements: [] as unknown[],
  refuse: {
    roleSwitch: false,
    listing: false,
    with: undefined as Error | undefined,
  },
}));

vi.mock("@opentab/db", () => ({
  createDb: () => ({
    transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        execute: async (query: unknown) => {
          statements.push(query);
          if (refuse.with) throw refuse.with;
          if (
            refuse.roleSwitch &&
            new PgDialect().sqlToQuery(query as never).sql.includes("role")
          ) {
            // What drizzle throws: its own message, the server's in `cause`.
            throw new Error('Failed query: set local role "opentab_backup"', {
              cause: new Error(
                'permission denied to set role "opentab_backup"',
              ),
            });
          }
          return [{ snapshot: "00000003-1" }];
        },
        select: () => ({
          from: (table: unknown) => {
            const rows = refuse.listing
              ? Promise.reject(
                  new Error('Failed query: select "storage_key" from ...', {
                    cause: new Error(
                      "query would be affected by row-level security policy",
                    ),
                  }),
                )
              : Promise.resolve(rowsOf(table));
            // A query that only some callers narrow with `where`.
            rows.catch(() => {});
            return Object.assign(rows, {
              where: () => rows,
            });
          },
        }),
      }),
  }),
}));

import { files } from "@opentab/db/schema";
import { withBackupSnapshot } from "../../lib/tenancy/backup";
import { failedQuery, VALUE } from "../helpers/query-error-fixtures";

const stored = { path: "org/files/abc.pdf", size: 3, sha256: "abc" };
const rowsOf = (table: unknown) => (table === files ? [stored] : []);

const texts = () =>
  statements.map((q) => new PgDialect().sqlToQuery(q as never).sql);

describe("the backup snapshot transaction", () => {
  beforeEach(() => {
    statements.length = 0;
    refuse.roleSwitch = false;
    refuse.listing = false;
    refuse.with = undefined;
    delete process.env.BACKUP_DATABASE_URL;
    process.env.DATABASE_URL = "postgres://u:p@h:5432/d";
  });

  it("switches to the backup role and turns row-level security off before it exports the snapshot", async () => {
    await withBackupSnapshot(async () => {});
    expect(texts()).toEqual([
      'set local role "opentab_backup"',
      "set local row_security = off",
      "select pg_export_snapshot() as snapshot",
    ]);
  });

  it("lists the files of bills", async () => {
    await expect(withBackupSnapshot(async () => {})).resolves.toEqual([stored]);
  });

  it("logs why a refused role switch failed and names BACKUP_DATABASE_URL", async () => {
    refuse.roleSwitch = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(withBackupSnapshot(async () => {})).rejects.toThrow(
        /BACKUP_DATABASE_URL/,
      );
      expect(error.mock.calls.join("\n")).toContain(
        "permission denied to set role",
      );
    } finally {
      error.mockRestore();
    }
  });

  it("logs the cause of a refused read, which a bare Failed query hides", async () => {
    refuse.listing = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(withBackupSnapshot(async () => {})).rejects.toThrow(
        /Failed query/,
      );
      expect(error.mock.calls.join("\n")).toContain(
        "row-level security policy",
      );
    } finally {
      error.mockRestore();
    }
  });

  it("reports a failed query without its values, in the log and the cause", async () => {
    refuse.with = failedQuery("opentab_backup");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const thrown = (await withBackupSnapshot(async () => {}).catch(
      (e: unknown) => e,
    )) as Error;
    const log = error.mock.calls.join("\n");
    error.mockRestore();
    expect(thrown.message).toMatch(/BACKUP_DATABASE_URL/);
    expect((thrown.cause as Error).name).toBe("QueryError");
    expect(log).toContain("Failed query (select opentab_backup 22P02)");
    expect(log).not.toContain(VALUE);
  });

  it("throws a failed query of the transaction as a QueryError", async () => {
    process.env.BACKUP_DATABASE_URL = "postgres://u:p@h:5432/d";
    refuse.with = failedQuery();
    await expect(withBackupSnapshot(async () => {})).rejects.toMatchObject({
      name: "QueryError",
    });
  });
});
