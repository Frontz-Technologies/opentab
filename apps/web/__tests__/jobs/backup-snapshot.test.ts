import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { QueryError } from "@opentab/db/query-error";

const { statements, refuse } = vi.hoisted(() => ({
  statements: [] as unknown[],
  refuse: { roleSwitch: false, listing: false },
}));

vi.mock("@opentab/db", () => ({
  createDb: () => ({
    transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        execute: async (query: unknown) => {
          statements.push(query);
          if (
            refuse.roleSwitch &&
            new PgDialect().sqlToQuery(query as never).sql.includes("role")
          ) {
            // What `createDb` throws: the server's text only in `reason`.
            throw new QueryError({
              code: "42501",
              reason: 'permission denied to set role "opentab_backup"',
            });
          }
          return [{ snapshot: "00000003-1" }];
        },
        selectDistinct: () => ({
          from: () =>
            refuse.listing
              ? Promise.reject(
                  new QueryError({
                    operation: "select expense_attachments",
                    code: "42501",
                    reason:
                      "query would be affected by row-level security policy",
                  }),
                )
              : Object.assign(Promise.resolve([]), { where: async () => [] }),
        }),
      }),
  }),
}));

import { withBackupSnapshot } from "../../lib/tenancy/backup";

const texts = () =>
  statements.map((q) => new PgDialect().sqlToQuery(q as never).sql);

describe("the backup snapshot transaction", () => {
  beforeEach(() => {
    statements.length = 0;
    refuse.roleSwitch = false;
    refuse.listing = false;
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

  it("logs the reason of a refused read, which the message leaves out", async () => {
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
});
