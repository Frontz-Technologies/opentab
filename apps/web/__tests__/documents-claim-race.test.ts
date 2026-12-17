import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, hooks } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  hooks: { beforeDraft: null as null | (() => Promise<void>) },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// Runs between the early open-flag check and the claim of the row.
vi.mock("@/lib/documents/draft-expense", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/documents/draft-expense")>();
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

import { createExpenseFromSourceRecord } from "@/lib/documents";

describe("drafting an expense from a source record: claim step", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "claim-race");
  });
  afterAll(async () => teardown());

  it("leaves no expense behind when a flag appears after the early check", async () => {
    const target = await seedExpense(dbHolder.current, orgId);
    const [doc] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_received",
        externalRef: "RACE-1",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "RACE-1",
      })
      .returning();
    const before = (
      await dbHolder.current
        .select()
        .from(expenses)
        .where(eq(expenses.orgId, orgId))
    ).length;

    hooks.beforeDraft = async () => {
      hooks.beforeDraft = null;
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "number_conflict",
        expenseId: target.id,
        inboundDocumentId: doc.id,
      });
    };
    const result = await createExpenseFromSourceRecord(orgId, doc.id);

    expect(result.kind).toBe("not_found");
    const after = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(after).toHaveLength(before);
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, doc.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(row.matchedExpenseId).toBeNull();
  });
});
