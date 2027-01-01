import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  inboxItems,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import {
  readFor,
  seedOrg,
  sourceRecord,
  seedFile,
} from "./helpers/documents-fixtures";
import { db as appDb } from "@/lib/db";

import { purchaseFiles, purchasesOf, seedBill } from "./helpers/purchase-view";
const { dbHolder, lock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  lock: {
    held: 0,
    turns: [] as string[],
    tail: Promise.resolve() as Promise<unknown>,
  },
}));

// A stand-in for the advisory lock: one turn at a time, in order; a nested
// call for the same organisation runs at once, like the real lock.
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const { serialReentrantLock } = await import("./helpers/org-lock-stub");
  const turn = serialReentrantLock();
  return {
    ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
    withOrgLock: (orgId: string, fn: () => Promise<unknown>) =>
      turn(orgId, async () => {
        lock.turns.push(orgId);
        lock.held++;
        try {
          return await fn();
        } finally {
          lock.held--;
        }
      }),
  };
});
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord, resumeSourceRecord } from "@/lib/inbox";
import { linkDocumentToBill } from "@/lib/inbox/link";

describe("resumeSourceRecord", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "resume-a");
  });
  afterAll(async () => {
    await teardown();
  });

  const unmatchedRow = async (externalRef: string) => {
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ externalRef, documentNumber: externalRef }),
      {
        manualOnly: true,
      },
    );
    expect(out.kind).toBe("unmatched");
    return out.inboxItemId;
  };
  const expenseCount = async () => (await purchasesOf(db(), orgId)).length;

  it("two resumes of one row at once draft one expense", async () => {
    const id = await unmatchedRow("RESUME-ONCE");
    const before = await expenseCount();
    const [a, b] = await Promise.all([
      resumeSourceRecord(orgId, id),
      resumeSourceRecord(orgId, id),
    ]);
    expect([a?.kind, b?.kind].sort()).toEqual(["created", undefined].sort());
    expect(await expenseCount()).toBe(before + 1);
  });

  it("prepares inside the organisation's turn", async () => {
    const id = await unmatchedRow("RESUME-LOCK");
    let held = -1;
    const out = await resumeSourceRecord(orgId, id, {
      prepare: async () => {
        held = lock.held;
        return readFor(dbHolder.current, orgId, "124.00", "24.00", {
          number: "RESUME-LOCK",
        });
      },
    });
    expect(out?.kind).toBe("created");
    expect(held).toBeGreaterThan(0);
  });

  it("a row the user ignored meanwhile is not linked and stays ignored", async () => {
    const id = await unmatchedRow("RESUME-IGNORED");
    await db()
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.IGNORED })
      .where(eq(inboxItems.id, id));
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, id));
    const expense = await seedBill(db(), orgId);

    const { id: fileId } = await seedFile(db(), orgId);

    const linked = await appDb.transaction((tx) =>
      linkDocumentToBill(
        tx,
        orgId,
        {
          ...row!,
          fileId,
        },
        expense.id,
        INBOX_ITEM_LINK_METHOD.NEW,
      ),
    );

    expect(linked).toBe(false);
    const [after] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, id));
    expect(after!.status).toBe(INBOX_ITEM_STATUS.IGNORED);
    expect(after!.documentId).toBeNull();
    expect(await purchaseFiles(db(), expense.id)).toHaveLength(0);
  });
  it("a repeat link to the same expense counts as linked, another expense does not", async () => {
    const id = await unmatchedRow("RESUME-REPEAT");
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, id));
    const first = await seedBill(db(), orgId);
    const other = await seedBill(db(), orgId);
    const link = (expenseId: string) =>
      appDb.transaction((tx) =>
        linkDocumentToBill(
          tx,
          orgId,
          row!,
          expenseId,
          INBOX_ITEM_LINK_METHOD.NEW,
        ),
      );
    expect(await link(first.id)).toBe(true);
    expect(await link(first.id)).toBe(true);
    expect(await link(other.id)).toBe(false);
    const [after] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, id));
    expect(after!.documentId).toBe(first.id);
  });
});
