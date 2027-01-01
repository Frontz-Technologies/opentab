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

vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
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
    // One page per run: a chain of two pages needs a follow-up run.
    REQUEST_LIMITS: { ...actual.REQUEST_LIMITS, defaultMaxPages: 1 },
    requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
      op === "RequestTransmittedDocs"
        ? m.transmitted(c, op, q)
        : m.received(c, op, q),
  };
});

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

const noMark = {
  list: "invoices" as const,
  index: 0,
  mark: null,
  paths: ["invoiceDetails[0].vatAmount"],
  reasons: ["decimals" as const],
};

describe("myDATA sync counts across a chain of runs", () => {
  it("a direction whose chain ended starts from zero in a follow-up run", async () => {
    m.received.mockResolvedValue(page([], { rejected: [noMark] }));
    m.transmitted.mockResolvedValueOnce(page([], { continuation: token(1) }));
    const first = await runMydataSync(orgId, { trigger: "schedule" });
    expect(first.more).toBe(true);
    await runMydataSync(orgId, { trigger: "continue" });
    const received = (await getSyncStatus(orgId)).directions.find(
      (d: { direction: string }) => d.direction === "received",
    );
    expect(received!.unreadable).toBe(1);
  });

  it("a scheduled run that resumes a saved chain keeps the earlier count", async () => {
    m.received.mockResolvedValueOnce(
      page([], { continuation: token(1), rejected: [noMark] }),
    );
    await runMydataSync(orgId, { trigger: "schedule" });
    await runMydataSync(orgId, { trigger: "schedule" });
    const status = await getSyncStatus(orgId);
    expect(status.needsReread).toBe(true);
    expect(status.directions[0]!.unreadable).toBe(1);
  });

  it("keeps needsReread and the unreadable count when the follow-up run that ends the chain finds nothing", async () => {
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
