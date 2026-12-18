import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  seedExpense,
  seedOrg,
  sourceRecord,
} from "./helpers/documents-fixtures";

const { dbHolder, hooks } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  hooks: { beforeLink: null as null | ((tx: unknown) => Promise<void>) },
}));

vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// Runs inside the click's transaction, before the link takes its locks.
vi.mock("@/lib/documents/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/documents/link")>();
  return {
    ...real,
    linkDocumentToExpense: async (
      ...args: Parameters<typeof real.linkDocumentToExpense>
    ) => {
      await hooks.beforeLink?.(args[0]);
      return real.linkDocumentToExpense(...args);
    },
  };
});

import { ingestSourceRecord, resolveFlag } from "@/lib/documents";

/** TX-5f-3: "Keep mine" closes its card only after the link worked. */
describe("keep mine: the card closes after the link", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("a link that fails because the expense went away leaves the card open", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "flag-order");
    const expense = await seedExpense(db, orgId);
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ amount: "150.00" }),
    );
    if (out.kind !== "flagged") throw new Error("expected flagged");
    hooks.beforeLink = async (tx) => {
      await (tx as typeof db)
        .delete(expenses)
        .where(eq(expenses.id, expense.id));
    };
    const result = await resolveFlag(orgId, out.flagIds[0], "keep");
    hooks.beforeLink = null;

    expect(result).toEqual({ kind: "not_found" });
    const [flag] = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, out.flagIds[0]));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    const [row] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, out.inboundDocumentId));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });
});
