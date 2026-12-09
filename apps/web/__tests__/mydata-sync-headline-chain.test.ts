import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { seedOrg } from "./helpers/documents-fixtures";
import { page, token } from "./helpers/mydata-sync-fixtures";

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: { received: vi.fn(), transmitted: vi.fn(), loadMydataConfig: vi.fn() },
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
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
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
      // One page per run: a chain of two pages needs a follow-up run.
      REQUEST_LIMITS: { ...actual.REQUEST_LIMITS, defaultMaxPages: 1 },
      requestPage: (c: unknown, op: string, q: unknown) =>
        op === "RequestTransmittedDocs"
          ? m.transmitted(c, op, q)
          : m.received(c, op, q),
    };
  },
);

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);
const { getSyncStatus } = await import(`${base}/status`);

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(dbHolder.current, `headline-chain-${++slug}`);
  for (const f of [m.received, m.transmitted]) {
    f.mockReset();
    f.mockResolvedValue(page([]));
  }
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue({
    aadeUserId: "user1",
    subscriptionKey: "key",
    environment: "production",
  });
});

describe("needs a re-read after a chain of several runs", () => {
  it("still reports it when the run that ends the chain is clean", async () => {
    const noMark = {
      list: "invoices" as const,
      index: 0,
      mark: null,
      paths: ["invoiceDetails[0].vatAmount"],
      reasons: ["decimals" as const],
    };
    m.received.mockResolvedValueOnce(
      page([], { continuation: token(1), rejected: [noMark] }),
    );
    const first = await runMydataSync(orgId, { trigger: "schedule" });
    expect(first.more).toBe(true);
    expect((await getSyncStatus(orgId)).needsReread).toBe(true);

    const last = await runMydataSync(orgId, { trigger: "continue" });
    expect(last.more).toBe(false);

    const status = await getSyncStatus(orgId);
    expect(status.needsReread).toBe(true);
    // The numbers cover the whole chain, not only its last run.
    expect(status.directions[0]!.unreadable).toBe(1);
  });
});
