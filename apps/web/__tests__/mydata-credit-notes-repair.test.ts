import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { purchasesOf } from "./helpers/purchase-view";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  documentFlags,
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// Parked credit notes are rebuilt from the stored payload, with no new
// download. The only network function is mocked.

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
const { records, runMydataSync } = await import("./helpers/sync");
const { MYDATA_CONNECTOR } = await import(`${base}/sync-state`);
const { toSourceRecord } = await import(`${base}/mapper`);
const { documentTaxIdKey } = await import("@/lib/inbox");
const { ingestSourceRecord, leaveUnsettled } = await import("./helpers/ingest");
const { getRevenue } = await import("../lib/reports/queries");

const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};
const year = new Date().getUTCFullYear();

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const THOUSAND: InvoiceSpec["lines"] = [{ net: "806.45", vat: "193.55" }];
const credit = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { type: "5.1", lines: THOUSAND, ...spec });

/** Stores a row the way the sync did before credit notes were built: parked. */
async function park(
  direction: "received" | "transmitted",
  doc: ReturnType<typeof invoice>,
  /** False for a type that is not built: its row is decided at once. */
  built = true,
) {
  const outcome = await ingestSourceRecord(
    orgId,
    toSourceRecord(doc, direction),
    { manualOnly: true },
  );
  expect(outcome.kind).toBe("unmatched");
  if (built) await leaveUnsettled(orgId, outcome.inboxItemId);
}

const sourceRows = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const expenseRows = () => purchasesOf(db(), orgId);
const creditRows = () =>
  db()
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.kind, "credit_note")));
// The stored bare number and country read as the text a client sees.
const taxText = (d: {
  counterpartyTaxId: string | null;
  counterpartyCountry: string | null;
}) => documentTaxIdKey(d.counterpartyTaxId ?? "", d.counterpartyCountry, "GR");
const lastCounts = async (connector: string) => {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, connector),
      ),
    );
  return row?.c as {
    created: number;
    createdCredit: number;
    failed: { mark: string; code: string }[];
  };
};
const failed = async (connector: string) =>
  (await lastCounts(connector)).failed;
const sync = () => runMydataSync(orgId, { trigger: "schedule" });

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `credit-repair-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
});

describe("AC-5: credit notes stored by earlier syncs count at the next run", () => {
  it("a parked supplier credit note becomes a negative expense, once", async () => {
    await park("received", credit(1));
    await sync();
    const rows = await expenseRows();
    expect(rows.map((r) => r.total)).toEqual(["-1000.00"]);
    expect(await lastCounts(MYDATA_CONNECTOR.received)).toMatchObject({
      created: 0,
      createdCredit: 1,
    });
    expect((await sourceRows())[0].documentId).toBe(rows[0].id);
    await sync();
    expect(await expenseRows()).toHaveLength(1);
    expect(m.received.mock.calls.map((c) => c[1])).toEqual([
      "RequestDocs",
      "RequestDocs",
    ]);
  });

  it("a supplier credit note with a deduction stores its mismatch flag amount unsigned", async () => {
    await park(
      "received",
      credit(1, {
        summary: { totalDeductionsAmount: "10.00" },
        gross: "990.00",
      }),
    );
    await sync();

    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags).toHaveLength(1);
    expect(
      (flags[0].detailJson as { documentAmount: string }).documentAmount,
    ).toBe("990.00");
    expect((await expenseRows()).map((r) => r.total)).toEqual(["-1000.00"]);

    const { describeExceptions, listExceptions } =
      await import("./helpers/inbox-readers");
    const cards = (
      await describeExceptions(orgId, await listExceptions(orgId))
    ).filter((c) => c.flagDetail);
    expect(cards).toHaveLength(1);
    expect(cards[0].flagDetail?.documentAmount).toBe("-990.00");
  });

  it("a sales credit note keeps the tax ID text bare for a Greek client and prefixed for a foreign one", async () => {
    await park(
      "transmitted",
      credit(1, { counterpartVat: "987654321", counterpartCountry: "GR" }),
    );
    await park(
      "transmitted",
      credit(2, { counterpartVat: "811111111", counterpartCountry: "DE" }),
    );
    await sync();
    const texts = (await creditRows()).map((c) => taxText(c)).sort();
    expect(texts).toEqual(["987654321", "DE811111111"].sort());
    // Another organisation's credit notes are not read.
    const other = await seedOrg(db(), `credit-other-${++slug}`);
    expect(
      await db().select().from(documents).where(eq(documents.orgId, other)),
    ).toHaveLength(0);
  });

  it("a parked sales credit note becomes an external credit note that lowers revenue", async () => {
    await park("transmitted", credit(1));
    await sync();
    const rows = await creditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].issuer).toBe("external");
    expect(await lastCounts(MYDATA_CONNECTOR.transmitted)).toMatchObject({
      created: 0,
      createdCredit: 1,
    });
    const march = [
      new Date(Date.UTC(year, 2, 1)),
      new Date(Date.UTC(year, 2, 31)),
    ];
    expect(
      (await getRevenue(orgId, march[0], march[1], db())).total,
    ).toBeCloseTo(-806.45, 2);
    await sync();
    expect(await creditRows()).toHaveLength(1);
  });

  it("types that are not built stay parked", async () => {
    await park("received", credit(1, { type: "13.31" }), false);
    await park("transmitted", credit(2, { type: "8.5" }), false);
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    expect(await creditRows()).toHaveLength(0);
    expect(
      (await sourceRows()).every(
        (r) => r.status === INBOX_ITEM_STATUS.UNMATCHED,
      ),
    ).toBe(true);
  });

  it("a credit note cancelled after it was stored is not built", async () => {
    await park("received", credit(1, { cancelledByMark: mark(501) }));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    expect((await sourceRows())[0].ignoreReason).toBe("cancelled_in_source");
  });
});

describe("a credit note whose build failed is tried again", () => {
  it("a sales credit note that cannot be built is reported at every run", async () => {
    await park("transmitted", credit(1, { net: "700.00" }));
    await sync();
    await sync();
    expect(await creditRows()).toHaveLength(0);
    expect(await failed(MYDATA_CONNECTOR.transmitted)).toEqual([
      { mark: mark(1), code: "totals_mismatch" },
    ]);
  });
});

describe("a cancellation reaching a parked credit note", () => {
  const cancel = async (n: number) => {
    const { applyCancellation } = await import(`${base}/record-dispatch`);
    const { emptyCounts } = await import(`${base}/counts`);
    const { emptyCursor } = await import(`${base}/cursor`);
    await applyCancellation(
      {
        orgId,
        direction: "received",
        startDate: "2000-01-01",
        dryRun: false,
        records: records(orgId),
        tried: new Set<string>(),
        counts: emptyCounts(),
      },
      {
        invoiceMark: mark(n),
        cancellationMark: mark(n + 500),
        cancellationDate: `${year}-04-01`,
      },
      emptyCursor("2000-01-01", "production", "acct"),
    );
  };

  it("is applied by the repair step for a built type, and flagged at once for another", async () => {
    await park("received", credit(1));
    await park("received", credit(2, { type: "13.31" }), false);
    await cancel(1);
    await cancel(2);
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags.map((f) => f.kind)).toEqual(["cancelled_in_source"]);
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    const first = (await sourceRows()).find((r) => r.externalRef === mark(1));
    expect(first).toMatchObject({
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "cancelled_in_source",
    });
  });
});

describe("a cancellation reaching a parked sales credit note", () => {
  it("is applied by the repair step for a built type, and flagged at once for another", async () => {
    const { applyCancellation } = await import(`${base}/record-dispatch`);
    const { emptyCounts } = await import(`${base}/counts`);
    const { emptyCursor } = await import(`${base}/cursor`);
    await park("transmitted", credit(1));
    await park("transmitted", credit(2, { type: "8.5" }), false);
    for (const n of [1, 2]) {
      await applyCancellation(
        {
          orgId,
          direction: "transmitted",
          startDate: "2000-01-01",
          dryRun: false,
          records: records(orgId),
          tried: new Set<string>(),
          counts: emptyCounts(),
        },
        {
          invoiceMark: mark(n),
          cancellationMark: mark(n + 500),
          cancellationDate: `${year}-04-01`,
        },
        emptyCursor("2000-01-01", "production", "acct"),
      );
    }
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags.map((f) => f.kind)).toEqual(["cancelled_in_source"]);
    await sync();
    expect(await creditRows()).toHaveLength(0);
    const first = (await sourceRows()).find((r) => r.externalRef === mark(1));
    expect(first).toMatchObject({
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "cancelled_in_source",
    });
  });
});
