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
  documentFlags,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { createBillFromRecord, ignoreSourceRecord } from "@/lib/inbox";
import { describeExceptions, listInbox } from "./helpers/inbox-readers";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  FIXTURE_DAY,
  invoice,
  page,
  refuseStoring,
} from "./helpers/mydata-sync-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

// A record that arrives in a form that cannot be read is shown, and a later
// good read books it once. Fictional data only.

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
    // Set to refuse the organisation's turn.
    busy: false,
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      if (m.busy) throw new real.OrgLockTimeoutError();
      return real.takeOrgTurn(...args);
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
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

vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import("./helpers/sync");
const { readSyncState, MYDATA_CONNECTOR } = await import(`${base}/sync-state`);

const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const good = (n: number) => invoice(mark(n));
/** The parser reads it; the record it becomes is refused. */
const unstorable = (n: number) =>
  invoice(mark(n), { lines: [{ net: "99999999999999.00", vat: "0.00" }] });
const rejected = (n: number) => ({
  list: "invoices" as const,
  index: 0,
  mark: mark(n),
  paths: ["invoiceDetails[0].vatAmount"],
  reasons: ["decimals" as const],
});

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const db = () => dbHolder.current;
const sync = (trigger: "schedule" | "manual" = "schedule") =>
  runMydataSync(orgId, { trigger });
const rowOf = async (n: number) =>
  (
    await db()
      .select()
      .from(inboxItems)
      .where(
        and(eq(inboxItems.orgId, orgId), eq(inboxItems.externalRef, mark(n))),
      )
  )[0];
const bills = () => purchasesOf(db(), orgId);
const openCards = (rowId: string) =>
  db()
    .select()
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.inboxItemId, rowId),
        eq(documentFlags.status, "open"),
      ),
    );
const replayFrom = async () =>
  (
    (await readSyncState(db(), orgId, MYDATA_CONNECTOR.received))
      ?.rawCursor as { replayFrom?: string | null }
  ).replayFrom;
const goodRead = async () => {
  m.received.mockResolvedValueOnce(page([good(1), good(2)]));
  await sync("manual");
};

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `damaged-${++slug}`);
  for (const f of [m.received, m.transmitted]) {
    f.mockReset();
    f.mockResolvedValue(page([]));
  }
  m.busy = false;
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue({
    aadeUserId: "user1",
    subscriptionKey: "key",
    environment: "production",
  });
});

describe.each([
  ["rejected by the parser", page([good(1)], { rejected: [rejected(2)] })],
  ["refused when stored", page([good(1), unstorable(2)])],
])("a record %s", (_name, first) => {
  beforeEach(async () => {
    m.received.mockResolvedValueOnce(first);
    await sync();
  });

  it("shows in the inbox with nothing of its content, and the others are booked", async () => {
    expect(await rowOf(2)).toMatchObject({
      kind: "bill",
      direction: "purchase",
      status: INBOX_ITEM_STATUS.UNMATCHED,
      reviewReason: "invalid_source",
      amount: null,
      rawPayloadJson: null,
    });
    expect(await bills()).toHaveLength(1);
  });

  it("asks for nothing to be read or typed, and names its MARK", async () => {
    const [view] = (
      await describeExceptions(orgId, await listInbox(orgId))
    ).filter((r) => r.inboxItemId && r.reviewReason === "invalid_source");

    expect(view).toMatchObject({
      recordRef: mark(2),
      readState: null,
      draftBlockedBy: "invalid_source",
    });
  });

  it("is dated the day it was fetched, when it names none", async () => {
    await db()
      .update(inboxItems)
      .set({ issueDate: null })
      .where(eq(inboxItems.id, (await rowOf(2)).id));
    const today = new Date().toISOString().slice(0, 10);

    const rows = await listInbox(orgId, {
      period: { from: today, to: today },
    });

    expect((await rowOf(2)).fetchedAt).not.toBeNull();
    expect(rows.map((r) => r.date)).toContain(today);
  });

  it("waits for Sync now again when the turn does not come", async () => {
    m.busy = true;
    await goodRead();
    expect(await rowOf(2)).toMatchObject({ reviewReason: "invalid_source" });
    expect(await replayFrom()).toBe(mark(2));

    m.busy = false;
    await goodRead();
    expect(await rowOf(2)).toMatchObject({ reviewReason: null });
    expect(await bills()).toHaveLength(2);
  });

  it("stays, and waits for Sync now, when the new record is not stored", async () => {
    const row = await rowOf(2);
    const allow = await refuseStoring(db(), mark(2));
    await goodRead();
    await allow();

    expect(await rowOf(2)).toMatchObject({
      id: row.id,
      reviewReason: "invalid_source",
    });
    expect(await replayFrom()).toBe(mark(2));

    await goodRead();
    expect(await rowOf(2)).toMatchObject({ id: row.id, reviewReason: null });
    expect(await bills()).toHaveLength(2);
  });

  it.each([
    ["with a bill that matches", true],
    ["with no bill to match", false],
  ])("drops the card of a cancellation it got unread, %s", async (_, has) => {
    const row = await rowOf(2);
    m.received.mockResolvedValueOnce(
      page([], {
        cancelledInvoices: [
          {
            invoiceMark: mark(2),
            cancellationMark: mark(90),
            cancellationDate: FIXTURE_DAY,
          },
        ],
      }),
    );
    await sync();
    expect(await openCards(row.id)).toHaveLength(1);
    if (has) {
      await seedBill(db() as never, orgId, {
        contactVatNumber: "123456789",
        expenseDate: FIXTURE_DAY,
        supplierInvoiceNumber: "A-0002",
      });
    }

    const cancelled = invoice(mark(2), { cancelledByMark: mark(90) });
    m.received.mockResolvedValueOnce(page([good(1), cancelled]));
    await sync("manual");

    const now = await rowOf(2);
    expect(now).toMatchObject({
      id: row.id,
      reviewReason: null,
      status: has ? INBOX_ITEM_STATUS.MATCHED : INBOX_ITEM_STATUS.IGNORED,
    });
    // Only the card the good read raised: on the bill, when there is one.
    expect((await openCards(row.id)).map((c) => c.documentId)).toEqual(
      has ? [now.documentId] : [],
    );
  });

  it("is refused a bill", async () => {
    const row = await rowOf(2);
    const out = await db().transaction((tx) =>
      createBillFromRecord(tx, orgId, row.id),
    );
    expect(out).toEqual({ kind: "unsupported", reason: "invalid_source" });
  });

  it("is booked once by a later good read", async () => {
    for (let i = 0; i < 2; i++) {
      m.received.mockResolvedValueOnce(page([good(1), good(2)]));
      await sync("manual");
    }
    expect(await rowOf(2)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      reviewReason: null,
    });
    expect(await bills()).toHaveLength(2);
  });

  it("stays ignored once ignored", async () => {
    const row = await rowOf(2);
    await ignoreSourceRecord(db(), orgId, row.id);
    m.received.mockResolvedValueOnce(page([good(1), good(2)]));
    await sync("manual");

    expect(await rowOf(2)).toMatchObject({
      id: row.id,
      status: INBOX_ITEM_STATUS.IGNORED,
    });
    expect(await bills()).toHaveLength(1);
  });
});
