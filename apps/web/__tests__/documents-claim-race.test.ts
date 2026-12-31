import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";
import { createExpenseFromSourceRecord } from "./helpers/inbox-writers";

const { dbHolder, hooks } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  hooks: { beforeDraft: null as null | (() => Promise<void>) },
}));

vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// Runs between the early open-flag check and the claim of the row.
vi.mock("@/lib/inbox/draft-expense", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/inbox/draft-expense")>();
  return {
    ...actual,
    canDraftWithRealRate: async (
      ...args: Parameters<typeof actual.canDraftWithRealRate>
    ) => {
      await hooks.beforeDraft?.();
      return actual.canDraftWithRealRate(...args);
    },
  };
});

describe("drafting a bill from a source record: claim step", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "claim-race");
  });
  afterAll(async () => teardown());

  it("leaves no bill behind when a flag appears after the early check", async () => {
    const target = await seedBill(dbHolder.current, orgId);
    const [doc] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId,
        kind: "bill",
        source: "mydata_received",
        externalRef: "RACE-1",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "RACE-1",
      })
      .returning();
    const before = (await purchasesOf(dbHolder.current, orgId)).length;

    hooks.beforeDraft = async () => {
      hooks.beforeDraft = null;
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "number_conflict",
        documentId: target.id,
        inboxItemId: doc.id,
      });
    };
    const result = await createExpenseFromSourceRecord(orgId, doc.id);

    expect(result.kind).toBe("not_found");
    const after = await purchasesOf(dbHolder.current, orgId);
    expect(after).toHaveLength(before);
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, doc.id));
    expect(row.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(row.documentId).toBeNull();
  });
});
