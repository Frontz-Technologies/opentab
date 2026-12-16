import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseAttachments } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, storeMock, deleteMock, lockCounts } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  storeMock: vi.fn(),
  deleteMock: vi.fn(),
  /** Advisory locks this connection held at the moment of each attachment insert. */
  lockCounts: [] as number[],
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeExpenseFile: storeMock,
  deleteStoredFile: deleteMock,
}));

import { addFileToExpense } from "@/lib/expenses/expense-files";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];
type Tx = Parameters<Parameters<TestDb["transaction"]>[0]>[0];

/** Counts the advisory locks the transaction's connection holds right now. */
async function advisoryLocks(tx: Tx): Promise<number> {
  const res = await tx.execute(
    sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()`,
  );
  const rows = (res as unknown as { rows?: { n: number }[] }).rows ?? res;
  return Number((rows as { n: number }[])[0].n);
}

/** The real test database, but each attachment insert first records the advisory locks held. */
function watched(real: TestDb): TestDb {
  const wrapTx = (tx: Tx): Tx =>
    new Proxy(tx, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (prop !== "insert") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (table: unknown) => {
          const builder = target.insert(table as typeof expenseAttachments);
          if (table !== expenseAttachments) return builder;
          return {
            values: async (v: never) => {
              lockCounts.push(await advisoryLocks(target));
              return builder.values(v);
            },
          };
        };
      },
    });
  return new Proxy(real, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === "transaction") {
        return (fn: (tx: Tx) => Promise<unknown>, cfg?: never) =>
          target.transaction((tx) => fn(wrapTx(tx)), cfg);
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const pdf = Buffer.from("%PDF-1.4 same bytes");

describe("the same file added to two expenses at once", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let real: TestDb;

  beforeAll(async () => {
    const ctx = await createTestDb();
    real = ctx.db;
    dbHolder.current = watched(ctx.db);
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "files-race");
    let n = 0;
    storeMock.mockImplementation(async () => `${orgId}/receipts/f${++n}.pdf`);
  });
  afterAll(async () => teardown());

  it("keeps exactly one attachment, the other gets 'already used'", async () => {
    const a = await seedExpense(real, orgId);
    const b = await seedExpense(real, orgId);
    const results = await Promise.all([
      addFileToExpense(orgId, a.id, { bytes: pdf, name: "a.pdf" }),
      addFileToExpense(orgId, b.id, { bytes: pdf, name: "b.pdf" }),
    ]);
    expect(results.filter((r) => r.kind === "added")).toHaveLength(1);
    expect(results.filter((r) => r.kind === "refused")).toEqual([
      { kind: "refused", code: "usedElsewhere", expenseId: expect.any(String) },
    ]);
    const rows = await real.select().from(expenseAttachments);
    const held = rows.filter((r) => [a.id, b.id].includes(r.expenseId));
    expect(held).toHaveLength(1);
    // The refused copy's stored bytes are removed again.
    expect(deleteMock).toHaveBeenCalledTimes(1);
  });

  it("holds an advisory lock on the org and hash while it checks and inserts", async () => {
    lockCounts.length = 0;
    const c = await seedExpense(real, orgId);
    const other = Buffer.from("%PDF-1.4 other bytes");
    const result = await addFileToExpense(orgId, c.id, {
      bytes: other,
      name: "c.pdf",
    });
    expect(result.kind).toBe("added");
    expect(lockCounts).toEqual([1]);
    const [row] = await real
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, c.id));
    expect(row).toBeDefined();
  });
});
