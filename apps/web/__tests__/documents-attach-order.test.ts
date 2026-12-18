import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenseAttachments,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg, storedRow } from "./helpers/documents-fixtures";

const { dbHolder, hooks } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  hooks: { beforeLock: null as null | ((tx: unknown) => Promise<void>) },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "org/sources/a.pdf"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
// Runs after the attach read the record's target and before it takes the lock.
vi.mock("@/lib/expenses/lock-expense", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/expenses/lock-expense")>();
  return {
    ...real,
    lockExpense: async (...args: Parameters<typeof real.lockExpense>) => {
      await hooks.beforeLock?.(args[0]);
      return real.lockExpense(...args);
    },
  };
});

import { storeAndAttachFile } from "@/lib/documents/attach-file";

/** TX-5f-2: the target is read unlocked, locked first, and checked again. */
describe("attaching a file takes the expense lock first", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("a record moved to another expense before the lock is gone, nothing attached", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "attach-order");
    const first = await seedExpense(db, orgId);
    const second = await seedExpense(db, orgId);
    const row = await storedRow(db, orgId, {
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: first.id,
    });
    hooks.beforeLock = async (tx) => {
      hooks.beforeLock = null;
      await (tx as typeof db)
        .update(inboundDocuments)
        .set({ matchedExpenseId: second.id })
        .where(eq(inboundDocuments.id, row.id));
    };
    const result = await storeAndAttachFile(
      orgId,
      row.id,
      Buffer.from("pdf"),
      "a.pdf",
      "application/pdf",
    );

    expect(result).toBe("gone");
    expect(await db.select().from(expenseAttachments)).toHaveLength(0);
  });
});
