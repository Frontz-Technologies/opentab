import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  contacts,
  countryIntegrationSubmissions,
  invoices,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, page } from "./helpers/mydata-sync-fixtures";

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    received: vi.fn(),
    transmitted: vi.fn(),
    loadMydataConfig: vi.fn(),
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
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
// The only network seam: the mocked myDATA feed, one operation per direction.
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
const { MYDATA_CONNECTOR } = await import(`${base}/sync-state`);

const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};
const year = new Date().getUTCFullYear();
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const db = () => dbHolder.current;

const countsFor = async (connector: string) => {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, connector),
      ),
    );
  return row?.c as Record<string, number>;
};
const coreCounts = (c: Record<string, number>) => ({
  created: c.created,
  linked: c.linked,
  skipped: c.skipped,
});

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `both-dirs-${++slug}`);
  m.received.mockReset();
  m.transmitted.mockReset();
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
});

describe("one myDATA sync run covers both directions (mocked feed)", () => {
  it("counts created, linked and skipped for both directions, and a rerun of the same feed only skips", async () => {
    // An invoice issued here and already sent: the issued feed links it.
    const [contact] = await db()
      .insert(contacts)
      .values({ orgId, displayName: "Own client" })
      .returning();
    const [mine] = await db()
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        contactName: "Own client",
        issueDate: `${year}-03-10`,
        status: 2,
        invoiceNumber: "INV-0001",
        total: "124.00",
        balance: "124.00",
      })
      .returning();
    await db()
      .insert(countryIntegrationSubmissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        invoiceId: mine.id,
        externalId: mark(10),
        status: 2,
      });

    const queueBothFeeds = () => {
      m.received.mockResolvedValueOnce(
        page([invoice(mark(1)), invoice(mark(2))]),
      );
      m.transmitted.mockResolvedValueOnce(
        page([
          invoice(mark(10), { counterpartVat: "987654321" }),
          invoice(mark(11), { counterpartVat: "987654321" }),
        ]),
      );
    };

    queueBothFeeds();
    await expect(runMydataSync(orgId, { trigger: "manual" })).resolves.toEqual({
      status: "completed",
      more: false,
    });
    expect(m.received).toHaveBeenCalledTimes(1);
    expect(m.transmitted).toHaveBeenCalledTimes(1);
    expect(coreCounts(await countsFor(MYDATA_CONNECTOR.received))).toEqual({
      created: 2,
      linked: 0,
      skipped: 0,
    });
    expect(coreCounts(await countsFor(MYDATA_CONNECTOR.transmitted))).toEqual({
      created: 1,
      linked: 1,
      skipped: 0,
    });

    // Same feed again: nothing is made twice.
    queueBothFeeds();
    await runMydataSync(orgId, { trigger: "manual" });
    const received = coreCounts(await countsFor(MYDATA_CONNECTOR.received));
    const issued = coreCounts(await countsFor(MYDATA_CONNECTOR.transmitted));
    expect(received.created).toBe(0);
    expect(received.skipped).toBe(2);
    expect(issued.created).toBe(0);
    expect(issued.linked).toBe(0);
    expect(issued.skipped).toBe(2);
  });
});
