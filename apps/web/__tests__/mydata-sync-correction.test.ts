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
  documentFlags,
  documents,
  fiscalPeriods,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { MydataInboundError } from "@opentab/country-gr/mydata";
import type { BookOutcome, SourceRecords } from "@opentab/country-kit";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";
import { closePeriod } from "./books/writer-fixtures";
import {
  invoice,
  page,
  token,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// A run reads its pages before it books what was still waiting.
const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: { received: vi.fn(), transmitted: vi.fn() },
}));

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({
    loadMydataConfig: vi.fn(async () => ({
      aadeUserId: "user1",
      subscriptionKey: "key",
      environment: "production",
    })),
  }),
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

const { records } = await import("./helpers/sync");
const { runMydataSync } =
  await import("@/lib/country/providers/gr/integrations/mydata/inbound/sync");
const { MYDATA_CONNECTOR } =
  await import("@/lib/country/providers/gr/integrations/mydata/inbound/sync-state");
const { REQUEST_LIMITS } = await import("@opentab/country-gr/mydata");

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const db = () => dbHolder.current;

const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const money = (net: string): InvoiceSpec => ({
  lines: [{ net, vat: (Number(net) * 0.24).toFixed(2), cat: "1" }],
});
/** A document of a period the tests close: 124.00 unless `net` says otherwise. */
const doc = (n: number, net = "100.00", aa = "7") => ({
  ...invoice(mark(n), { date: "2026-01-10", aa, ...money(net) }),
  uid: `UID-${aa}`,
});
const cancel = (n: number) => ({
  invoiceMark: mark(n),
  cancellationMark: mark(900 + n),
  cancellationDate: "2026-01-11",
});
/** A record with no MARK that cannot be read: the page is held. */
const unreadable = {
  list: "incomeClassifications" as const,
  mark: null,
  reasons: ["empty" as const],
  paths: ["x"],
  index: 0,
};

type Side = "received" | "transmitted";
const next = (side: Side, ...pages: Parameters<typeof page>[]) => {
  for (const p of pages) m[side].mockResolvedValueOnce(page(...p));
};
const sync = (over: Partial<SourceRecords> = {}) =>
  runMydataSync(orgId, {
    trigger: "schedule",
    records: { ...records(orgId), ...over },
  });

const booked = async () =>
  (await db().select().from(documents).where(eq(documents.orgId, orgId))).map(
    (d) => [d.status === "void" ? "void" : "live", d.taxInclusiveTotal],
  );
const openCards = () =>
  db()
    .select()
    .from(documentFlags)
    .where(
      and(eq(documentFlags.orgId, orgId), eq(documentFlags.status, "open")),
    );
const rowOf = async (n: number) => {
  const [row] = await db()
    .select()
    .from(inboxItems)
    .where(
      and(eq(inboxItems.orgId, orgId), eq(inboxItems.externalRef, mark(n))),
    );
  return row;
};
const state = async () => {
  const [row] = await db()
    .select()
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, MYDATA_CONNECTOR.received),
      ),
    );
  return row;
};
const attemptsOf = async (n: number) => {
  const cursor = (await state())?.cursorJson as
    { attempts?: Record<string, number> } | undefined;
  return cursor?.attempts?.[mark(n)];
};

const refused = (code: string) =>
  vi.fn(async (): Promise<BookOutcome> => ({ kind: "refused", code }));

/** One record read while its period is closed, then the period opened. */
async function waiting(side: Side = "received") {
  await closePeriod(db(), orgId, "2026-01-01", "2026-01-31");
  next(side, [[doc(1)]]);
  await sync();
  expect(await booked()).toEqual([]);
  await db().delete(fiscalPeriods).where(eq(fiscalPeriods.orgId, orgId));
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
  orgId = await seedOrg(db(), `correction-${++slug}`);
  for (const f of [m.received, m.transmitted]) {
    f.mockReset();
    f.mockResolvedValue(page([]));
  }
});

describe("a correction read in the same run", () => {
  it("is what gets booked, with no card", async () => {
    await waiting();
    next("received", [[doc(1, "200.00")]]);
    await sync();
    expect(await booked()).toEqual([["live", "248.00"]]);
    expect(await openCards()).toEqual([]);
  });

  it("is used from a later page too", async () => {
    await waiting();
    next("received", [[], { continuation: token(1) }], [[doc(1, "200.00")]]);
    await sync();
    expect(await booked()).toEqual([["live", "248.00"]]);
  });

  it.each([
    ["fails to store", refused("not_stored")],
    ["meets a busy turn", vi.fn(async () => ({ kind: "busy" as const }))],
  ])("that %s leaves the old amount unbooked", async (_name, correct) => {
    await waiting();
    next("received", [[doc(1, "200.00")]]);
    await sync({ correct });
    expect(await booked()).toEqual([]);
  });

  it("that cannot be read leaves the old amount unbooked", async () => {
    await waiting();
    next("received", [
      [],
      {
        rejected: [{ ...unreadable, list: "invoices" as const, mark: mark(1) }],
      },
    ]);
    await sync();
    expect(await booked()).toEqual([]);
  });

  it("keeps a waiting record whose cancellation met a busy turn", async () => {
    await waiting();
    next("received", [[], { cancelledInvoices: [cancel(1)] }]);
    await sync({ cancel: vi.fn(async () => ({ kind: "busy" as const })) });
    expect(await booked()).toEqual([]);
  });

  it("saves what the waiting step changed under a new revision", async () => {
    await waiting();
    const rev = async () =>
      ((await state())?.cursorJson as { rev: number }).rev;
    const before = await rev();
    await sync({ book: refused("document_refused") });
    // One save for the page, one for the waiting step.
    expect(await rev()).toBe(before + 2);
  });

  it("counts one attempt for a record that fails", async () => {
    await waiting();
    const book = refused("document_refused");
    next("received", [[doc(1, "200.00")]]);
    await sync({ book, correct: refused("document_refused") });
    expect(book).not.toHaveBeenCalled();
    expect(await attemptsOf(1)).toBe(1);
  });
});

describe("the other waiting records are still booked", () => {
  it("when the page is held and holds them unchanged", async () => {
    await waiting();
    next("received", [[doc(1)], { rejected: [unreadable] }]);
    expect((await sync()).status).toBe("partial");
    expect(await booked()).toEqual([["live", "124.00"]]);
  });

  it("when a page cannot be fetched, and the run keeps that error", async () => {
    await waiting();
    m.received.mockRejectedValueOnce(new MydataInboundError("network"));
    await expect(sync()).rejects.toThrow(MydataInboundError);
    expect(await booked()).toEqual([["live", "124.00"]]);
    expect((await state())?.lastError).toBe("network");
  });

  it("only when the chain ends, not at the page cap", async () => {
    await waiting();
    let n = 0;
    m.received.mockImplementation(async () =>
      n < REQUEST_LIMITS.defaultMaxPages
        ? page([], { continuation: token(++n) })
        : page([]),
    );
    expect((await sync()).more).toBe(true);
    expect(await booked()).toEqual([]);
    await sync();
    expect(await booked()).toEqual([["live", "124.00"]]);
  });

  it("and a failure of a first run without a cursor is kept", async () => {
    await waiting();
    await db()
      .delete(connectorSyncStates)
      .where(eq(connectorSyncStates.orgId, orgId));
    m.received.mockRejectedValueOnce(new MydataInboundError("network"));
    await expect(sync({ book: refused("document_refused") })).rejects.toThrow(
      MydataInboundError,
    );
    expect(await attemptsOf(1)).toBe(1);
  });

  it("stops quietly when another run moved the cursor", async () => {
    await waiting();
    const book = vi.fn(async (): Promise<BookOutcome> => {
      await db()
        .update(connectorSyncStates)
        .set({ cursorJson: { rev: 99 } })
        .where(eq(connectorSyncStates.orgId, orgId));
      return { kind: "refused", code: "document_refused" };
    });
    expect((await sync({ book })).status).toBe("superseded");
  });
});

describe.each(["received", "transmitted"] as const)(
  "a waiting record cancelled in this run (%s)",
  (side) => {
    it("is never booked", async () => {
      await waiting(side);
      next(side, [[], { cancelledInvoices: [cancel(1)] }]);
      await sync();
      expect(await booked()).toEqual([]);
      expect((await rowOf(1))?.status).toBe(INBOX_ITEM_STATUS.IGNORED);
    });

    it("gets no card when its reissue has another amount", async () => {
      await waiting(side);
      next(side, [[doc(2, "200.00")], { cancelledInvoices: [cancel(1)] }]);
      await sync();
      expect(await booked()).toEqual([["live", "248.00"]]);
      expect(await openCards()).toEqual([]);
      expect((await rowOf(1))?.status).toBe(INBOX_ITEM_STATUS.IGNORED);
    });
  },
);

describe("a cancelled record that nothing replaced", () => {
  it("with another amount than a typed bill keeps its cards", async () => {
    await seedBill(db(), orgId, {
      supplierInvoiceNumber: "A 7",
      contactVatNumber: "123456789",
      expenseDate: "2026-01-10",
    });
    next("received", [[{ ...doc(1, "200.00"), cancelledByMark: mark(901) }]]);
    await sync();
    expect((await openCards()).map((c) => c.kind)).toContain("amount_mismatch");
  });
});
