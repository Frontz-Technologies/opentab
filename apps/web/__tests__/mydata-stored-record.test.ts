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
  documents,
  fiscalPeriods,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";
import { closePeriod } from "./books/writer-fixtures";

// What the tax office last said about a record is on its row; the tax authority is mocked.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: { received: vi.fn(), transmitted: vi.fn() },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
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
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<typeof import("@opentab/country-gr/mydata")>()),
  requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
    op === "RequestTransmittedDocs"
      ? m.transmitted(c, op, q)
      : m.received(c, op, q),
}));

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);
const { previewMarkPaid } = await import(`${base}/mark-paid`);
const { prepareReceivedFromRow } = await import(`${base}/received-builder`);
const { createBillFromRecord, planBillFromRecord } =
  await import("@/lib/inbox");

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const MARK = "400000000000001";
const CANCEL_MARK = "400000000000099";
const doubled: InvoiceSpec = { lines: [{ net: "200.00", vat: "48.00" }] };
/** One line of the same sums as the default record, split in two. */
const split: InvoiceSpec = {
  lines: [
    { net: "60.00", vat: "14.40" },
    { net: "40.00", vat: "9.60" },
  ],
};
const record = (spec: InvoiceSpec = {}, url?: string) => ({
  ...invoice(MARK, { aa: "1", ...spec }),
  ...(url ? { downloadingInvoiceUrl: url } : {}),
});
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const read = async (doc: ReturnType<typeof record>) => {
  m.received.mockResolvedValueOnce(page([doc]));
  await sync();
};
const sold = async () => {
  m.transmitted.mockResolvedValueOnce(page([record()]));
  await sync();
};
const cancel = async (direction: "received" | "transmitted" = "received") => {
  m[direction].mockResolvedValueOnce(
    page([], {
      cancelledInvoices: [
        {
          invoiceMark: MARK,
          cancellationMark: CANCEL_MARK,
          cancellationDate: "2026-04-01",
        },
      ],
    }),
  );
  await sync();
};
const row = async () =>
  (await db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId)))[0]!;
const payload = async () =>
  (await row()).rawPayloadJson as {
    cancelledByMark?: string;
    invoiceDetails?: { netValue: string }[];
  };
const bills = () =>
  db().select().from(documents).where(eq(documents.orgId, orgId));
const cards = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const close = () => closePeriod(db(), orgId, "2026-01-01", "2026-03-31");
const reopen = () =>
  db().delete(fiscalPeriods).where(eq(fiscalPeriods.orgId, orgId));

async function bookFromInbox() {
  const { id } = await row();
  const plan = await planBillFromRecord(orgId, id, prepareReceivedFromRow);
  return db().transaction((tx) =>
    createBillFromRecord(tx, orgId, id, { plan }),
  );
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
  orgId = await seedOrg(db(), `stored-record-${++slug}`);
  for (const f of [m.received, m.transmitted]) {
    f.mockReset();
    f.mockResolvedValue(page([]));
  }
});

describe("a record read again", () => {
  it("A5: a corrected record booked from the inbox gets the new lines", async () => {
    await close();
    await read(record());
    await read(record(doubled));
    await reopen();
    expect(await bookFromInbox()).toMatchObject({ kind: "created" });
    expect(await bills()).toMatchObject([
      { taxExclusiveTotal: "200.00", vatTotal: "48.00" },
    ]);
  });

  it("A2: a booked record keeps the new lines beside the new amount", async () => {
    await read(record());
    await read(record(doubled));
    expect((await payload()).invoiceDetails).toMatchObject([
      { netValue: "200.00" },
    ]);
    expect(await cards()).toMatchObject([{ kind: "amount_mismatch" }]);
  });

  it("B1: lines that change while the sums stay are stored, with no card", async () => {
    await read(record());
    await read(record(split));
    expect((await payload()).invoiceDetails).toHaveLength(2);
    expect(await cards()).toEqual([]);
  });

  it("B3: an identical read writes nothing", async () => {
    await read(record());
    const before = await row();
    await read(record());
    expect(await row()).toEqual(before);
  });
});

describe("a cancellation", () => {
  it("C1: is stored on a booked record", async () => {
    await read(record());
    await cancel();
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
  });

  it("C7: is stored on an ignored record, with no card", async () => {
    await close();
    await read(record());
    await db()
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.IGNORED })
      .where(eq(inboxItems.orgId, orgId));
    await cancel();
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
    expect(await cards()).toEqual([]);
  });

  it("C8: on a damaged row survives the good read", async () => {
    m.received.mockResolvedValueOnce(
      page([], {
        rejected: [
          {
            list: "invoices",
            mark: MARK,
            index: 0,
            issueDate: "2026-03-10",
            paths: ["invoiceSummary"],
            reasons: ["missing"],
          },
        ],
      }),
    );
    await sync();
    await cancel();
    await read(record());
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
    expect(await bills()).toEqual([]);
  });

  it("D1: is kept by a read that lacks it, and the record is not booked", async () => {
    await close();
    await read(record());
    await cancel();
    await read(record(doubled));
    await reopen();
    await sync();
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
    expect(await bills()).toEqual([]);
    expect((await row()).status).toBe(INBOX_ITEM_STATUS.IGNORED);
  });
});

describe("mark all as paid", () => {
  const marked = async (card?: {
    status: string;
    detailJson?: { waiting: string };
  }) => {
    await sold();
    const { id, documentId } = await row();
    await db()
      .update(inboxItems)
      .set({
        rawPayloadJson: { ...(await payload()), cancelledByMark: CANCEL_MARK },
      })
      .where(and(eq(inboxItems.id, id), eq(inboxItems.orgId, orgId)));
    if (card) {
      await db()
        .insert(documentFlags)
        .values({
          orgId,
          kind: "cancelled_in_source",
          inboxItemId: id,
          documentId,
          ...card,
        });
    }
    return (await previewMarkPaid(db(), orgId, "2027-01-01")).count;
  };

  it("E1: leaves out a cancellation not yet applied", async () => {
    expect(await marked()).toBe(0);
  });

  it("E2: leaves out an open card", async () => {
    expect(await marked({ status: DOCUMENT_FLAG_STATUS.OPEN })).toBe(0);
  });

  it("E3: leaves out a waiting card a person closed", async () => {
    expect(
      await marked({
        status: DOCUMENT_FLAG_STATUS.DISMISSED,
        detailJson: { waiting: "period_closed" },
      }),
    ).toBe(0);
  });

  it("E4: takes an invoice whose card a person dismissed", async () => {
    expect(await marked({ status: DOCUMENT_FLAG_STATUS.DISMISSED })).toBe(1);
  });
});

describe("the download link", () => {
  const link = "https://example.test/doc.pdf";

  it("F1: a record without a link says so", async () => {
    await read(record());
    expect((await row()).pdfState).toBe("no_link");
  });

  it("F2: a record with a link waits", async () => {
    await read(record({}, link));
    expect((await row()).pdfState).toBeNull();
  });

  it("F3, F4: a later read brings the link and takes it away", async () => {
    await read(record());
    await read(record({}, link));
    expect((await row()).pdfState).toBeNull();
    await read(record());
    expect((await row()).pdfState).toBe("no_link");
  });

  it("F5: a finished fetch keeps its state", async () => {
    await read(record({}, link));
    await db()
      .update(inboxItems)
      .set({ pdfState: "fetched" })
      .where(eq(inboxItems.orgId, orgId));
    await read(record());
    expect((await row()).pdfState).toBe("fetched");
  });
});
