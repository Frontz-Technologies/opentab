import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenseAttachments,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  planFor,
  seedExpense,
  seedOrg,
  sourceRecord,
} from "./helpers/documents-fixtures";
import { db as appDb } from "@/lib/db";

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
vi.mock("@/lib/documents/lock", async (importOriginal) => {
  const { serialReentrantLock } = await import("./helpers/org-lock-stub");
  const turn = serialReentrantLock();
  return {
    ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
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

import {
  ingestSourceRecord,
  linkDocumentToExpense,
  resumeSourceRecord,
} from "@/lib/documents";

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
    return out.inboundDocumentId;
  };
  const expenseCount = async () =>
    (await db().select().from(expenses).where(eq(expenses.orgId, orgId)))
      .length;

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
        return planFor(dbHolder.current, orgId, "124.00", "24.00", {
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
      .update(inboundDocuments)
      .set({ status: INBOUND_DOCUMENT_STATUS.IGNORED })
      .where(eq(inboundDocuments.id, id));
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, id));
    const expense = await seedExpense(db(), orgId);

    const linked = await appDb.transaction((tx) =>
      linkDocumentToExpense(
        tx,
        orgId,
        {
          ...row!,
          filePath: "k",
          fileName: "a.pdf",
          mimeType: "application/pdf",
          contentSha256: "h",
        },
        expense.id,
        INBOUND_DOCUMENT_LINK_METHOD.NEW,
      ),
    );

    expect(linked).toBe(false);
    const [after] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, id));
    expect(after!.status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
    expect(after!.matchedExpenseId).toBeNull();
    expect(
      await db()
        .select()
        .from(expenseAttachments)
        .where(and(eq(expenseAttachments.expenseId, expense.id))),
    ).toHaveLength(0);
  });
  it("a repeat link to the same expense counts as linked, another expense does not", async () => {
    const id = await unmatchedRow("RESUME-REPEAT");
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, id));
    const first = await seedExpense(db(), orgId);
    const other = await seedExpense(db(), orgId);
    const link = (expenseId: string) =>
      appDb.transaction((tx) =>
        linkDocumentToExpense(
          tx,
          orgId,
          row!,
          expenseId,
          INBOUND_DOCUMENT_LINK_METHOD.NEW,
        ),
      );
    expect(await link(first.id)).toBe(true);
    expect(await link(first.id)).toBe(true);
    expect(await link(other.id)).toBe(false);
    const [after] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, id));
    expect(after!.matchedExpenseId).toBe(first.id);
  });
});
