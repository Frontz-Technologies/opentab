import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const { statements } = vi.hoisted(() => ({ statements: [] as unknown[] }));

vi.mock("@opentab/db", () => ({
  createDb: () => ({
    transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        execute: async (query: unknown) => {
          statements.push(query);
          return [{ snapshot: "00000003-1" }];
        },
        selectDistinct: () => ({
          from: () =>
            Object.assign(Promise.resolve([]), { where: async () => [] }),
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
});
