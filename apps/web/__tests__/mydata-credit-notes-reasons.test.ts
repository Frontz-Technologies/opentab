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
import { connectorSyncStates, inboxItems } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// Credit notes that cannot be built report why in the to-do list; sync counts
// them apart from invoices. No test calls the tax authority.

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

vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    undefined,
    {
      getFile: vi.fn(),
      deleteStoredFile: vi.fn(),
    },
  ),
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
const { MYDATA_CONNECTOR } = await import(`${base}/sync-state`);
const { describeExceptions, listExceptions } =
  await import("./helpers/inbox-readers");

const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const credit = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), {
    type: "5.1",
    lines: [{ net: "806.45", vat: "193.55" }],
    ...spec,
  });
const sync = () => runMydataSync(orgId, { trigger: "schedule" });

async function reasons() {
  const views = await describeExceptions(orgId, await listExceptions(orgId));
  return views.map((v) => v.draftBlockedBy).sort();
}

async function counts(direction: "received" | "transmitted") {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, MYDATA_CONNECTOR[direction]),
      ),
    );
  return row?.c as { created: number; createdCredit: number };
}

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `credit-reason-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
});

describe("AC-8: a parked credit note names the real reason", () => {
  it("a purchase credit whose lines miss its totals says so", async () => {
    m.received.mockResolvedValueOnce(page([credit(1, { net: "700.00" })]));
    await sync();
    expect(await reasons()).toEqual(["credit_totals"]);
  });

  it("a credit no build was ever tried for says why too", async () => {
    const { toSourceRecord } = await import(`${base}/mapper`);
    const { ingestSourceRecord } = await import("@/lib/inbox");
    const record = toSourceRecord(credit(1, { net: "700.00" }), "received");
    await ingestSourceRecord(orgId, record, { manualOnly: true });

    const [row] = await db()
      .select({ failed: inboxItems.buildFailure })
      .from(inboxItems)
      .where(eq(inboxItems.orgId, orgId));
    expect(row.failed).toBeNull();
    expect(await reasons()).toEqual(["credit_totals"]);
  });

  it("a purchase credit of a type left for the user keeps the generic reason", async () => {
    m.received.mockResolvedValueOnce(
      page([credit(1, { type: "13.31", currency: "USD", net: "700.00" })]),
    );
    await sync();
    expect(await reasons()).toEqual(["credit_note"]);
  });

  it("a sales credit in dollars and one with bad totals say the same", async () => {
    m.transmitted.mockResolvedValueOnce(
      page([
        credit(1, { currency: "USD", counterpartVat: "094014201" }),
        credit(2, { net: "700.00", counterpartVat: "094014201" }),
      ]),
    );
    await sync();
    expect(await reasons()).toEqual(["credit_currency", "credit_totals"]);
  });
});

describe("a credit note is counted in its own words", () => {
  it("a received credit counts as a credit, not as an invoice", async () => {
    m.received.mockResolvedValueOnce(page([credit(1)]));
    await sync();
    expect(await counts("received")).toMatchObject({
      created: 0,
      createdCredit: 1,
    });
  });

  it("a sales credit counts as a credit, not as an invoice", async () => {
    m.transmitted.mockResolvedValueOnce(
      page([credit(1, { counterpartVat: "094014201" })]),
    );
    await sync();
    expect(await counts("transmitted")).toMatchObject({
      created: 0,
      createdCredit: 1,
    });
  });
});
