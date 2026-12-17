import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenses } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, page } from "./helpers/mydata-sync-fixtures";

// "Create expense" from the inbox locks the source row and then takes the
// expense number from the sequence. The documents engine, which books a received document, must
// take the same order. PGlite has one connection, so two paths cannot wait on
// each other here; the test pins the order of the calls instead.

const { dbHolder, m, calls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: { transmitted: vi.fn(), received: vi.fn(), loadMydataConfig: vi.fn() },
  calls: [] as string[],
}));

vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
// Marks the claim of the source row: an UPDATE of inbound_document inside a
// transaction takes the row lock (`claimRow`).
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
              if (table === inboundDocuments) calls.push("lock-row");
              return (target as { update: (t: unknown) => unknown }).update(
                table,
              );
            }
          : bound(target, key),
    });
  const probe = (real: object) =>
    new Proxy(real, {
      get: (target, key) =>
        key === "transaction"
          ? (fn: (tx: object) => unknown) =>
              (
                target as {
                  transaction: (f: (tx: object) => unknown) => unknown;
                }
              ).transaction((tx) => fn(probeTx(tx)))
          : bound(target, key),
    });
  return {
    get db() {
      return probe(dbHolder.current);
    },
  };
});
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/sequences/sequence-numbers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/sequences/sequence-numbers")>();
  return {
    ...actual,
    nextSequenceNumbers: (
      ...args: Parameters<typeof actual.nextSequenceNumbers>
    ) => {
      calls.push(`sequence:${args[2]}`);
      return actual.nextSequenceNumbers(...args);
    },
  };
});
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/request-docs",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../lib/country/providers/gr/integrations/mydata/inbound/request-docs")
      >();
    return {
      ...actual,
      requestPage: (c: unknown, op: string, q: unknown) =>
        op === "RequestTransmittedDocs"
          ? m.transmitted(c, op, q)
          : m.received(c, op, q),
    };
  },
);

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);

let teardown: () => Promise<void>;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

describe("received document engine lock order", () => {
  it("locks the source row before it takes the expense number", async () => {
    const orgId = await seedOrg(dbHolder.current, "builder-lock-order");
    m.received.mockResolvedValue(page([]));
    m.loadMydataConfig.mockResolvedValue({
      aadeUserId: "user1",
      subscriptionKey: "key",
      environment: "production",
    });
    m.transmitted.mockResolvedValueOnce(
      page([
        invoice("400000000000001", {
          type: "14.2",
          lines: [{ net: "100.00", vat: "0.00", cat: "7" }],
        }),
      ]),
    );
    m.transmitted.mockResolvedValue(page([]));
    calls.length = 0;

    await runMydataSync(orgId, { trigger: "schedule" });

    const made = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(made).toHaveLength(1);
    expect(calls.indexOf("lock-row")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("sequence:expense")).toBeGreaterThan(
      calls.indexOf("lock-row"),
    );
  });
});
