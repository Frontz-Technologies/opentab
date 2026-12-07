import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenses, inboundDocuments } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, hook } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  /** Runs right after the draft expense is made, before the row is claimed. */
  hook: { after: null as null | (() => Promise<void>) },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/documents/draft-expense", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/documents/draft-expense")>();
  return {
    ...real,
    createExpenseFromRecord: async (
      ...args: Parameters<typeof real.createExpenseFromRecord>
    ) => {
      const id = await real.createExpenseFromRecord(...args);
      await hook.after?.();
      return id;
    },
  };
});

import {
  createExpenseFromSourceRecord,
  setReadState,
  stageSourceFile,
} from "@/lib/documents";

describe("Create expense on an unread file while a read is saved", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "unread-race");
  });
  afterAll(async () => {
    await teardown();
  });

  it("loses the claim when the reading was saved in between, and leaves no draft", async () => {
    const out = await stageSourceFile(orgId, {
      buffer: Buffer.from("%PDF-1.7 race"),
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: "race-1",
      mailDate: "2026-03-09",
    });
    if (out.kind !== "staged") throw new Error("expected staged");
    const id = out.inboundDocumentId;
    await setReadState(orgId, id, "incomplete");
    // The reader job saves its amount after the draft was made.
    hook.after = async () => {
      await dbHolder.current
        .update(inboundDocuments)
        .set({ amount: "50.00", issueDate: "2026-03-10" })
        .where(eq(inboundDocuments.id, id));
    };

    const result = await createExpenseFromSourceRecord(orgId, id);
    hook.after = null;

    expect(result.kind).toBe("not_found");
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, id));
    expect(row.matchedExpenseId).toBeNull();
    const all = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(all).toHaveLength(0);
  });
});
