import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { documents } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, page } from "./helpers/mydata-sync-fixtures";

// Lock order must match the documents engine: claim the source row, then write
// the bill. PGlite has one connection, so the test pins call order instead.

const { dbHolder, m, calls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: { transmitted: vi.fn(), received: vi.fn(), loadMydataConfig: vi.fn() },
  calls: [] as string[],
}));

vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
// Marks the claim of the source row: an UPDATE of inbox_item inside a
// transaction takes the row lock (`claimRow`).
vi.mock("@/lib/tenancy/pool", async () => {
  const { documents, inboxItems } = await import("@opentab/db/schema");
  const bound = (target: object, key: string | symbol) => {
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  type Run = (f: (tx: object) => unknown) => unknown;
  // Savepoints are probed too: the books write the bill in one.
  const probe = (real: object): object =>
    new Proxy(real, {
      get: (target, key) => {
        if (key === "transaction") {
          return (fn: (tx: object) => unknown) =>
            (target as { transaction: Run }).transaction((tx) => fn(probe(tx)));
        }
        if (key === "update" || key === "insert") {
          return (table: unknown) => {
            if (table === inboxItems && key === "update") {
              calls.push("lock-row");
            }
            if (table === documents && key === "insert") {
              calls.push("insert-bill");
            }
            return (bound(target, key) as (t: unknown) => unknown)(table);
          };
        }
        return bound(target, key);
      },
    });
  return {
    get appDb() {
      return probe(dbHolder.current);
    },
  };
});
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => {
  const actual = await orig<typeof import("@opentab/country-gr/mydata")>();
  return {
    ...actual,
    requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
      op === "RequestTransmittedDocs"
        ? m.transmitted(c, op, q)
        : m.received(c, op, q),
  };
});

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
  it("claims the source row before it writes the bill", async () => {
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
      .from(documents)
      .where(eq(documents.orgId, orgId));
    expect(made).toHaveLength(1);
    expect(calls.indexOf("lock-row")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("insert-bill")).toBeGreaterThan(
      calls.indexOf("lock-row"),
    );
  });
});
