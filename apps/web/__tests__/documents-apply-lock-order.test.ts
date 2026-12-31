import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb } from "@opentab/db/test-utils";
import { planFor, seedOrg, storedRow } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

// PGlite has one connection, so two writers cannot wait on each other here.
// Pins call order: the bill the key holds is locked before the records.
const { dbHolder, calls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  calls: [] as string[],
}));

vi.mock("@/lib/db", async () => {
  const { inboxItems: rowsTable } = await import("@opentab/db/schema");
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
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: serialReentrantLock(),
}));
vi.mock("@/lib/inbox/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/link")>();
  return {
    ...real,
    lockBill: async (...args: Parameters<typeof real.lockBill>) => {
      calls.push(`lock:${args[2]}`);
      return real.lockBill(...args);
    },
  };
});

import { db as probedDb } from "@/lib/db";
import { identityOfRow } from "@/lib/inbox";
import { type ReconciledDoc } from "@/lib/inbox/apply";
import { applyReconciled } from "./helpers/apply-reconciled";
import { insertBill } from "@/lib/inbox/bill-draft";

describe("a write that links a waiting record: lock order", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("locks the bill the key holds before the records", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "apply-order");
    const plan = await planFor(db, orgId, "124.00", "24.00");
    const key = `K-${randomUUID()}`;
    const { id: billId } = await db.transaction((tx) =>
      insertBill(tx as never, plan.bill, key),
    );
    const waiting = await storedRow(db, orgId);
    const own = await storedRow(db, orgId);
    const doc: ReconciledDoc = {
      entity: "expense",
      identity: identityOfRow(own),
      insert: async (tx, k) => (await insertBill(tx, plan.bill, k)).id,
    };
    calls.length = 0;
    const res = await applyReconciled(probedDb, orgId, doc, {
      idempotencyKey: key,
      resolve: { kind: "link", target: { type: "source", id: waiting.id } },
    });
    expect(res.kind).toBe("created");
    expect(calls.indexOf(`lock:${billId}`)).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("lock-rows")).toBeGreaterThan(
      calls.indexOf(`lock:${billId}`),
    );
  });
});
