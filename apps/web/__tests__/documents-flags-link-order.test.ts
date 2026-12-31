import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documents,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder, hooks, calls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  hooks: { beforeLink: null as null | ((tx: unknown) => Promise<void>) },
  calls: [] as string[],
}));

vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
// Marks the close of a card: an UPDATE of document_flag inside a transaction.
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", async () => {
  const { documentFlags: flagsTable } = await import("@opentab/db/schema");
  const bound = (target: object, key: string | symbol) => {
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  const probeTx = (tx: object): object =>
    new Proxy(tx, {
      get: (target, key) =>
        // The writers open savepoints in the click's transaction.
        key === "transaction"
          ? (fn: (sp: object) => unknown) =>
              (
                target as {
                  transaction: (f: (sp: object) => unknown) => unknown;
                }
              ).transaction((sp) => fn(probeTx(sp)))
          : key === "update"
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
// The bill lock every writer takes, seen where it reaches the books.
vi.mock("@/lib/books", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/books")>();
  return {
    ...real,
    lockDocuments: async (...args: Parameters<typeof real.lockDocuments>) => {
      calls.push("lock-bill");
      return real.lockDocuments(...args);
    },
  };
});
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// Runs inside the click's transaction, before the link takes its locks.
vi.mock("@/lib/inbox/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/link")>();
  return {
    ...real,
    linkDocumentToBill: async (
      ...args: Parameters<typeof real.linkDocumentToBill>
    ) => {
      await hooks.beforeLink?.(args[0]);
      return real.linkDocumentToBill(...args);
    },
  };
});

import { ingestSourceRecord, type AfterLink } from "@/lib/inbox";
import { resolveFlag } from "./helpers/inbox-writers";

/** TX-5f-3: "Keep mine" closes its card only after the link worked. */
describe("keep mine: the card closes after the link", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("a link that fails because the bill went away leaves the card open", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "flag-order");
    const bill = await seedBill(db, orgId);
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ amount: "150.00" }),
    );
    if (out.kind !== "flagged") throw new Error("expected flagged");
    hooks.beforeLink = async (tx) => {
      await (tx as typeof db)
        .update(documents)
        .set({ status: "void" })
        .where(eq(documents.id, bill.id));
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
      .from(inboxItems)
      .where(eq(inboxItems.id, out.inboxItemId));
    expect(row.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("keep mine locks the bill before it closes the card", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "flag-order-keep");
    await seedBill(db, orgId);
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ amount: "150.00" }),
    );
    if (out.kind !== "flagged") throw new Error("expected flagged");
    calls.length = 0;
    await resolveFlag(orgId, out.flagIds[0], "keep");
    expect(calls.indexOf("lock-bill")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("close-flag")).toBeGreaterThan(
      calls.indexOf("lock-bill"),
    );
  });
});
