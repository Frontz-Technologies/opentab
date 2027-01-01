import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentAttachments,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg, storedRow } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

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
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
// Runs after the attach read the record's target and before it takes the lock.
vi.mock("@/lib/inbox/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/link")>();
  return {
    ...real,
    lockRecordAndTarget: async (
      ...args: Parameters<typeof real.lockRecordAndTarget>
    ) => {
      await hooks.beforeLock?.(args[0]);
      return real.lockRecordAndTarget(...args);
    },
  };
});

import { storeAndAttachFile } from "@/lib/inbox/attach-file";

/** TX-5f-2: the target is read unlocked, locked first, and checked again. */
describe("attaching a file takes the bill lock first", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("a record moved to another bill before the lock is gone, nothing attached", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "attach-order");
    const first = await seedBill(db, orgId);
    const second = await seedBill(db, orgId);
    const row = await storedRow(db, orgId, {
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: first.id,
    });
    hooks.beforeLock = async (tx) => {
      hooks.beforeLock = null;
      await (tx as typeof db)
        .update(inboxItems)
        .set({ documentId: second.id })
        .where(eq(inboxItems.id, row.id));
    };
    const result = await storeAndAttachFile(
      orgId,
      row.id,
      Buffer.from("pdf"),
      "a.pdf",
      "application/pdf",
    );

    expect(result).toBe("gone");
    expect(await db.select().from(documentAttachments)).toHaveLength(0);
  });
});
