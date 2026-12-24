import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb } from "@opentab/db/test-utils";
import { seedOrg, storedRow } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

// PGlite has one connection, so two writers cannot wait on each other here.
// Pins call order: the expense the key holds is locked before the records.
const { dbHolder, calls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  calls: [] as string[],
}));

vi.mock("@/lib/db", async () => {
  const { inboundDocuments: rowsTable } = await import("@opentab/db/schema");
  const bound = (target: object, key: string | symbol) => {
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  // Follows a select chain; `.for("update")` on the records table is the row lock.
  const chain = (builder: object, table: unknown): object =>
    new Proxy(builder, {
      get: (target, key) => {
        const value = bound(target, key);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const next = (value as (...a: unknown[]) => object)(...args);
          const from = key === "from" ? args[0] : table;
          if (key === "for" && from === rowsTable) calls.push("lock-rows");
          return typeof next === "object" && next !== null
            ? chain(next, from)
            : next;
        };
      },
    });
  const probeTx = (tx: object) =>
    new Proxy(tx, {
      get: (target, key) =>
        key === "select"
          ? (...args: unknown[]) =>
              chain(
                (target as { select: (...a: unknown[]) => object }).select(
                  ...args,
                ),
                null,
              )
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));
vi.mock("@/lib/expenses/lock-expense", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/expenses/lock-expense")>();
  return {
    ...real,
    lockExpense: async (...args: Parameters<typeof real.lockExpense>) => {
      calls.push(`lock:${args[2]}`);
      return real.lockExpense(...args);
    },
  };
});

import { db as probedDb } from "@/lib/db";
import { identityOfRow } from "@/lib/documents";
import { applyReconciled, type ReconciledDoc } from "@/lib/documents/apply";
import { insertDraftExpense, prepareDraftExpense } from "@/lib/expenses";

describe("a write that links a waiting record: lock order", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("locks the expense the key holds before the records", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "apply-order");
    const prepared = await prepareDraftExpense(dbHolder.current, orgId, {
      contactId: "",
      expenseDate: "2026-03-10",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      supplierInvoiceNumber: "TPY 0012",
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      categoryId: "",
      description: "",
      notes: "",
      items: [
        {
          sortOrder: 0,
          name: "Item",
          description: "",
          quantity: "1",
          unitPrice: "100.00",
          taxRate: "24",
        },
      ],
    });
    const key = `K-${randomUUID()}`;
    const { expense } = await insertDraftExpense(db as never, orgId, prepared, {
      importIdempotencyKey: key,
    });
    const waiting = await storedRow(db, orgId);
    const own = await storedRow(db, orgId);
    const doc: ReconciledDoc = {
      entity: "expense",
      identity: identityOfRow(own),
      insert: async (tx, k) =>
        (
          await insertDraftExpense(tx, orgId, prepared, {
            importIdempotencyKey: k,
          })
        ).expense.id,
    };
    calls.length = 0;
    const res = await applyReconciled(probedDb, orgId, doc, {
      idempotencyKey: key,
      resolve: { kind: "link", target: { type: "source", id: waiting.id } },
    });
    expect(res.kind).toBe("created");
    expect(calls.indexOf(`lock:${expense.id}`)).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("lock-rows")).toBeGreaterThan(
      calls.indexOf(`lock:${expense.id}`),
    );
  });
});
