import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { INBOUND_DOCUMENT_LINK_METHOD } from "@opentab/db/schema";
import { db as probedDb } from "@/lib/db";
import {
  planFor,
  seedExpense,
  seedOrg,
  storedRow,
} from "./helpers/documents-fixtures";

// PGlite has one connection, so writers cannot contend here. The test asserts
// call order instead: every expense lock precedes the claim.
const { dbHolder, calls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  calls: [] as string[],
}));

vi.mock("@/lib/db", async () => {
  const { inboundDocuments } = await import("@opentab/db/schema");
  const bound = (target: object, key: string | symbol) => {
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  const probeTx = (tx: object) =>
    new Proxy(tx, {
      get: (target, key) =>
        key === "update"
          ? (table: unknown) => {
              if (table === inboundDocuments) calls.push("claim-row");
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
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

vi.mock("@/lib/documents/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/documents/link")>();
  return {
    ...real,
    lockBill: async (...args: Parameters<typeof real.lockBill>) => {
      calls.push(`lock:${args[2]}`);
      return real.lockBill(...args);
    },
  };
});

import {
  inOneTransaction,
  insertKeyedDraft,
  claimAndFill,
} from "@/lib/documents/claim";

const METHOD = INBOUND_DOCUMENT_LINK_METHOD.UID;

/** TX-5f-4: the expense is locked before the record is claimed. */
describe("claim step lock order", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "claim-order");
  });
  afterAll(async () => teardown());

  it("claimAndFill locks the expense, then claims the record", async () => {
    const expense = await seedExpense(dbHolder.current, orgId);
    const row = await storedRow(dbHolder.current, orgId);
    calls.length = 0;
    await inOneTransaction(probedDb, (tx) =>
      claimAndFill(tx, orgId, row, expense.id, METHOD),
    );
    expect(calls.indexOf(`lock:${expense.id}`)).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("claim-row")).toBeGreaterThan(
      calls.indexOf(`lock:${expense.id}`),
    );
  });

  it("insertKeyedDraft locks the older expense of a card before the claim", async () => {
    const older = await seedExpense(dbHolder.current, orgId);
    const row = await storedRow(dbHolder.current, orgId);
    const plan = await planFor(dbHolder.current, orgId, "124.00", "24.00", {
      trusted: true,
    });
    calls.length = 0;
    await inOneTransaction(probedDb, async (tx) => {
      const made = await insertKeyedDraft(
        tx,
        orgId,
        row,
        plan,
        "key-new",
        METHOD,
        {
          suggestionOf: older.id,
        },
      );
      return typeof made === "string" ? made : null;
    });
    expect(calls.indexOf(`lock:${older.id}`)).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("claim-row")).toBeGreaterThan(
      calls.indexOf(`lock:${older.id}`),
    );
  });

  it("insertKeyedDraft locks the bill a key already holds before the claim", async () => {
    const first = await storedRow(dbHolder.current, orgId);
    const second = await storedRow(dbHolder.current, orgId);
    const plan = await planFor(dbHolder.current, orgId, "124.00", "24.00", {
      trusted: true,
    });
    const key = "key-held";
    const held = await inOneTransaction(probedDb, async (tx) => {
      const made = await insertKeyedDraft(tx, orgId, first, plan, key, METHOD);
      return typeof made === "string" ? made : null;
    });
    calls.length = 0;
    await inOneTransaction(probedDb, async (tx) => {
      const made = await insertKeyedDraft(tx, orgId, second, plan, key, METHOD);
      return typeof made === "string" ? made : null;
    });
    expect(calls.indexOf(`lock:${held}`)).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("claim-row")).toBeGreaterThan(
      calls.indexOf(`lock:${held}`),
    );
  });
});
