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
  fillOf,
  seedExpense,
  seedFlag,
  seedOrg,
  sourceRecord,
  storedRow,
} from "./helpers/documents-fixtures";

const { dbHolder, hooks, calls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  hooks: { beforeLink: null as null | ((tx: unknown) => Promise<void>) },
  calls: [] as string[],
}));

vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
// Marks the close of a card: an UPDATE of document_flag inside a transaction.
vi.mock("@/lib/db", async () => {
  const { documentFlags: flagsTable } = await import("@opentab/db/schema");
  const bound = (target: object, key: string | symbol) => {
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  const probeTx = (tx: object) =>
    new Proxy(tx, {
      get: (target, key) =>
        key === "update"
          ? (table: unknown) => {
              if (table === flagsTable) calls.push("close-flag");
              return (target as { update: (t: unknown) => unknown }).update(
                table,
              );
            }
          : bound(target, key),
    });
  return {
    get db() {
      const real = dbHolder.current as unknown as {
        transaction: (f: (tx: object) => unknown) => unknown;
      };
      return new Proxy(real, {
        get: (target, key) =>
          key === "transaction"
            ? (fn: (tx: object) => unknown) =>
                target.transaction((tx) => fn(probeTx(tx)))
            : bound(target, key),
      });
    },
  };
});
vi.mock("@/lib/expenses/lock-expense", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/expenses/lock-expense")>();
  return {
    ...real,
    lockExpense: async (...args: Parameters<typeof real.lockExpense>) => {
      calls.push("lock-expense");
      return real.lockExpense(...args);
    },
  };
});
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

import {
  ingestSourceRecord,
  resolveFlag,
  type AfterLink,
} from "@/lib/documents";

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

  it("keep mine locks the expense before it closes the card", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "flag-order-keep");
    await seedExpense(db, orgId);
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ amount: "150.00" }),
    );
    if (out.kind !== "flagged") throw new Error("expected flagged");
    calls.length = 0;
    await resolveFlag(orgId, out.flagIds[0], "keep");
    expect(calls.indexOf("lock-expense")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("close-flag")).toBeGreaterThan(
      calls.indexOf("lock-expense"),
    );
  });

  it("a card that only closes, with a fill, locks the expense before it closes the card", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "flag-order-close");
    const a = await seedExpense(db, orgId);
    const row = await storedRow(db, orgId);
    const flag = await seedFlag(db, orgId, {
      kind: "possible_duplicate",
      expenseId: a.id,
      inboundDocumentId: row.id,
      detailJson: { reason: "several", documentAmount: "124.00" },
    });
    calls.length = 0;
    await resolveFlag(
      orgId,
      flag.id,
      "dismiss",
      fillOf("124.00", "24.00") as unknown as AfterLink,
    );
    expect(calls.indexOf("lock-expense")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("close-flag")).toBeGreaterThan(
      calls.indexOf("lock-expense"),
    );
  });
});
