import {
  ingestSourceRecord,
  leaveUnsettled,
  refreshStoredRow,
} from "./helpers/ingest";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documents,
  fiscalPeriods,
  users,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
  type DocumentFlagStatus,
} from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";
import { closePeriod } from "./books/writer-fixtures";
import { listExceptions } from "./helpers/inbox-readers";

// What the tax office last said about a record is on its row; the tax authority is mocked.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: { received: vi.fn(), transmitted: vi.fn() },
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
const { resolveFlag } = await import("./helpers/inbox-writers");
const { fillMissingVat } = await import(`${base}/fill-vat`);
const { records, runMydataSync } = await import("./helpers/sync");
const { previewMarkPaid } = await import(`${base}/mark-paid`);
const { prepareReceivedFromRow } = await import(`${base}/received-builder`);
const {
  createBillFromRecord,
  bookRecordForSupplier,
  planBillFromRecord,
  planRecordWithoutSupplier,
} = await import("@/lib/inbox");
const { toSourceRecord } = await import(`${base}/mapper`);
const { applyCancellation, dispatchInvoice } = await import(
  `${base}/record-dispatch`
);
const { processPage } = await import(`${base}/page-processor`);
const { recordAttempt } = await import(`${base}/cursor-advance`);
const { emptyCounts } = await import(`${base}/counts`);
const { emptyCursor } = await import(`${base}/cursor`);
const { describeExceptions } = await import("./helpers/inbox-readers");
const { retryWaitingCancels } = await import(`${base}/retry-waiting-cancels`);
const { cardLines } = await import("@/app/(app)/documents/todo-list");
const { getPdfStateForExpense } = await import("@/lib/document-fetch");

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

describe("a cancellation card of an unbooked record", () => {
  const busy = { book: async () => ({ kind: "busy" as const }) };

  it("survives a changed read whose booking is busy, until a booking decides", async () => {
    await close();
    await read(record());
    await cancel();
    expect(await cards()).toMatchObject([{ kind: "cancelled_in_source" }]);

    await expect(
      dispatchInvoice({ ...context(), records: busy }, record(doubled)),
    ).rejects.toThrow();
    expect(await cards()).toMatchObject([{ kind: "cancelled_in_source" }]);

    await reopen();
    await sync();
    expect((await row()).status).toBe(INBOX_ITEM_STATUS.IGNORED);
    expect(await cards()).toEqual([]);
  });
});

/** A record that arrived in a closed period and waits, the period open again. */
async function unbooked() {
  await close();
  await read(record());
  await reopen();
}
const sourceOf = (doc: ReturnType<typeof record>) => ({
  ...toSourceRecord(doc, "received"),
  kind: "invoice" as const,
});
const context = () => ({
  orgId,
  direction: "received" as const,
  startDate: "2026-01-01",
  dryRun: false,
  records: records(orgId),
  tried: new Set<string>(),
  counts: emptyCounts(),
});
/** A cancellation event alone: no repair step runs before it. */
const cancelOnly = () =>
  applyCancellation(
    context(),
    { invoiceMark: MARK, cancellationMark: CANCEL_MARK },
    emptyCursor(),
  );
/** A bill a person has from a mail, for the same purchase. */
const mailBill = (amount: string) =>
  ingestSourceRecord(orgId, {
    ...sourceRecord({
      source: "mailbox",
      counterpartyTaxId: "123456789",
      documentNumber: "A-1",
    }),
    amount,
  });
/** Refuses cancellation cards until the returned function is called. */
async function refuseCards() {
  await db().execute(
    sql.raw(`create or replace function refuse_card() returns trigger
      language plpgsql as $$ begin raise 'refused'; end $$`),
  );
  await db().execute(
    sql.raw(`create trigger refuse_card before insert on document_flag
      for each row when (new.kind = 'cancelled_in_source')
      execute function refuse_card()`),
  );
  return () => db().execute(sql`drop trigger refuse_card on document_flag`);
}
const storedFlag = (status: DocumentFlagStatus) => async () => {
  const { id, documentId } = await row();
  await db().insert(documentFlags).values({
    orgId,
    kind: "cancelled_in_source",
    inboxItemId: id,
    documentId,
    status,
  });
};
/** A stored record that nothing booked and no card asks about. */
const waiting = async () => {
  const out = await ingestSourceRecord(orgId, sourceOf(record()), {
    manualOnly: true,
  });
  await leaveUnsettled(orgId, out.inboxItemId);
};
const carded = async () =>
  db()
    .insert(documentFlags)
    .values({
      orgId,
      kind: "possible_duplicate",
      inboxItemId: (await row()).id,
    });
const ignore = () =>
  db()
    .update(inboxItems)
    .set({ status: INBOX_ITEM_STATUS.IGNORED })
    .where(eq(inboxItems.orgId, orgId));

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

  it("A1: a waiting record keeps the new lines", async () => {
    await waiting();
    const { id } = await row();
    await refreshStoredRow(orgId, id, sourceOf(record(doubled)), {
      manualOnly: true,
    });
    expect((await payload()).invoiceDetails).toMatchObject([
      { netValue: "200.00" },
    ]);
  });

  it("A3: a carded record keeps the new lines", async () => {
    await unbooked();
    await carded();
    await read(record(split));
    expect((await payload()).invoiceDetails).toHaveLength(2);
    expect(await bills()).toEqual([]);
  });

  it("A6, B2: an ignored record is left as it was", async () => {
    await unbooked();
    await ignore();
    const before = await row();
    await read(record(doubled));
    expect(await row()).toEqual(before);
  });

  it("A4: a record that gave up is read again only after Sync now", async () => {
    await unbooked();
    let cursor = emptyCursor();
    for (let i = 0; i < 5; i++) cursor = recordAttempt(cursor, MARK);
    await processPage(context(), page([record(doubled)]), cursor);
    expect((await row()).amount).toBe("124.00");
    await processPage(context(), page([record(doubled)]), emptyCursor());
    expect((await row()).amount).toBe("248.00");
  });

  it("A5: repair books the new lines once the period opens", async () => {
    await close();
    await read(record());
    await read(record(doubled));
    await reopen();
    await sync();
    expect(await bills()).toMatchObject([{ vatTotal: "48.00" }]);
  });

  it("A: a sale keeps the new lines and asks about the new total", async () => {
    await sold();
    m.transmitted.mockResolvedValueOnce(page([record(doubled)]));
    await sync();
    expect((await payload()).invoiceDetails).toMatchObject([
      { netValue: "200.00" },
    ]);
    expect(await cards()).toMatchObject([
      { kind: "amount_mismatch", status: "open" },
    ]);
  });

  it("a carded record whose number is corrected loses the card and is booked", async () => {
    await unbooked();
    await carded();
    await read(record({ aa: "7" }));
    expect(await cards()).toEqual([]);
    expect(await bills()).toMatchObject([{ number: "A 7" }]);
  });

  it("stores a kind that turns from invoice to credit", async () => {
    await waiting();
    const { id } = await row();
    await refreshStoredRow(
      orgId,
      id,
      { ...sourceOf(record()), kind: "credit_note" },
      { manualOnly: true },
    );
    expect((await row()).kind).toBe("supplier_credit");
  });

  it("a booked record with a new date stores it and asks about it", async () => {
    await read(record());
    await read(record({ date: "2026-03-11" }));
    expect((await row()).issueDate).toBe("2026-03-11");
    expect(await bills()).toMatchObject([{ issueDate: "2026-03-10" }]);
    expect(await cards()).toMatchObject([
      {
        kind: "amount_mismatch",
        detailJson: {
          differences: [
            { field: "date", ours: "2026-03-10", theirs: "2026-03-11" },
          ],
        },
      },
    ]);
  });

  it("stores a new number, day and currency beside the new lines", async () => {
    await waiting();
    const { id } = await row();
    const next = record({ aa: "7", date: "2026-03-11", currency: "USD" });
    await refreshStoredRow(orgId, id, sourceOf(next), { manualOnly: true });
    expect(await row()).toMatchObject({
      documentNumber: "A 7",
      documentNumberNormalized: expect.stringContaining("7"),
      issueDate: "2026-03-11",
      currency: "USD",
    });
  });

  it("B1: a carded record stores new lines and keeps its card", async () => {
    await unbooked();
    await carded();
    await read(record(split));
    expect(await cards()).toHaveLength(1);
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

  it("C2: on a waiting record is left to repair, with no card", async () => {
    await waiting();
    await cancelOnly();
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
    expect(await cards()).toEqual([]);
  });

  it("C3: on a record repair will not take raises a card", async () => {
    await unbooked();
    await carded();
    await cancel();
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
    expect((await cards()).map((c) => c.kind)).toContain("cancelled_in_source");
  });

  it("C5: of a closed period raises a card", async () => {
    await close();
    await read(record());
    await cancel();
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
    expect(await cards()).toMatchObject([{ kind: "cancelled_in_source" }]);
  });

  it("C6: of a sale in a closed period waits with the stated mark", async () => {
    await sold();
    await close();
    await cancel("transmitted");
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
    expect(await cards()).toMatchObject([
      { detailJson: { waiting: "period_closed" } },
    ]);
    const card = (await listExceptions(orgId)).find(
      (e) => e.flagKind === "cancelled_in_source",
    )!;
    expect(
      cardLines(
        ((key: string) => key) as Parameters<typeof cardLines>[0],
        card as Parameters<typeof cardLines>[1],
        null,
        {} as Parameters<typeof cardLines>[3],
        "cancelled_in_source",
      ),
    ).toEqual(["todo.cancelled.waiting"]);
  });

  it("D2: is kept on a booked record read again, with one card", async () => {
    await read(record());
    await cancel();
    await read(record(split));
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
    expect(await cards()).toHaveLength(1);
  });

  it("C7: is stored on an ignored record, with no card", async () => {
    await unbooked();
    await ignore();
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

describe("a cancelled record is never booked by a person", () => {
  const refused = { kind: "unsupported", reason: "cancelled_at_source" };

  it("one that waits for a supplier: a card, and naming one is refused", async () => {
    await read(record({ issuerVat: null }));
    expect((await row()).buildFailure).toBe("supplier_required");
    const plan = await planRecordWithoutSupplier(
      orgId,
      (await row()).id,
      prepareReceivedFromRow,
    );
    await cancel();
    expect(await cards()).toMatchObject([{ kind: "cancelled_in_source" }]);
    const { id } = await row();
    expect(
      await db().transaction((tx) =>
        bookRecordForSupplier(tx, orgId, id, {
          plan: plan && "refused" in plan ? null : plan,
          supplier: () => Promise.reject(new Error("no contact is made")),
        }),
      ),
    ).toEqual({ kind: "cancelled_at_source" });
    expect(await bills()).toEqual([]);
  });

  it("C2: one that waits for the next run", async () => {
    await waiting();
    await cancelOnly();
    expect(await bookFromInbox()).toEqual(refused);
    expect(await bills()).toEqual([]);
  });

  it("C3: one with a duplicate card, answered 'Not a duplicate'", async () => {
    await waiting();
    await carded();
    await cancelOnly();
    const { id } = await row();
    const [card] = (await cards()).filter(
      (c) => c.kind === "possible_duplicate",
    );
    expect(
      await db().transaction((tx) =>
        createBillFromRecord(tx, orgId, id, { closeFlagId: card!.id }),
      ),
    ).toEqual(refused);
    expect(await bills()).toEqual([]);
  });
});

describe("a stored cancellation that was not acted on", () => {
  it("C9: raises the card on a later run after a throw past the link", async () => {
    await read(record());
    const allow = await refuseCards();
    await cancel();
    await allow();
    expect(await cards()).toEqual([]);
    await sync();
    expect(await cards()).toMatchObject([{ kind: "cancelled_in_source" }]);
  });

  it("C9: takes a sale we issued too", async () => {
    await sold();
    await db()
      .update(documents)
      .set({ issuer: "opentab", origin: "manual", integration: null })
      .where(eq(documents.orgId, orgId));
    await db()
      .update(inboxItems)
      .set({
        rawPayloadJson: { ...(await payload()), cancelledByMark: CANCEL_MARK },
      })
      .where(eq(inboxItems.orgId, orgId));
    await sync();
    expect(await cards()).toMatchObject([{ kind: "cancelled_in_source" }]);
    expect(await bills()).toMatchObject([{ status: "issued" }]);
  });

  it("C10: raises no card on a bill the person voided", async () => {
    await read(record());
    await db()
      .update(documents)
      .set({ status: "void", voidReason: "entered_in_error" })
      .where(eq(documents.orgId, orgId));
    await cancel();
    expect(await cards()).toEqual([]);
  });

  it("C11: leaves a sale whose card a person answered", async () => {
    await sold();
    await storedFlag("dismissed")();
    await cancel("transmitted");
    m.transmitted.mockResolvedValueOnce(
      page([{ ...record(), cancelledByMark: CANCEL_MARK }]),
    );
    await sync();
    expect(await bills()).toMatchObject([{ status: "issued" }]);
  });

  it("D1: a match is linked and carded, though the read lacks the mark", async () => {
    await waiting();
    await cancelOnly();
    await mailBill("248.00");
    await dispatchInvoice(context(), record(doubled));
    expect((await row()).documentId).not.toBeNull();
    expect(await bills()).toHaveLength(1);
    expect((await cards()).map((c) => c.kind)).toContain("cancelled_in_source");
  });

  it("D1: a re-read under the row lock keeps a mark stored meanwhile", async () => {
    await waiting();
    await cancelOnly();
    const { id } = await row();
    await refreshStoredRow(orgId, id, sourceOf(record(doubled)), {
      manualOnly: true,
    });
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);
  });
});

describe("the card of a waiting cancellation", () => {
  it("becomes a person's decision when the period opens on one", async () => {
    await sold();
    await close();
    await cancel("transmitted");
    await db()
      .update(documentFlags)
      .set({ status: DOCUMENT_FLAG_STATUS.DISMISSED })
      .where(eq(documentFlags.orgId, orgId));
    // Issued by us, so only a person voids it.
    await db()
      .update(documents)
      .set({ issuer: "opentab", origin: "manual", integration: null })
      .where(eq(documents.orgId, orgId));
    await reopen();
    await sync();
    expect(await cards()).toMatchObject([
      { status: DOCUMENT_FLAG_STATUS.OPEN, detailJson: null },
    ]);
  });
});

describe("mark all as paid", () => {
  const marked = async (card?: {
    status: DocumentFlagStatus;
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

  it("E2: leaves out an open card that names no document", async () => {
    await sold();
    const { id, documentId } = await row();
    await db()
      .update(inboxItems)
      .set({
        rawPayloadJson: { ...(await payload()), cancelledByMark: CANCEL_MARK },
      })
      .where(eq(inboxItems.id, id));
    await db().insert(documentFlags).values({
      orgId,
      kind: "cancelled_in_source",
      inboxItemId: id,
    });
    expect(documentId).not.toBeNull();
    expect((await previewMarkPaid(db(), orgId, "2027-01-01")).count).toBe(0);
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

  it("F6: a record without a link has no PDF status", async () => {
    await read(record());
    const { documentId } = await row();
    expect(await getPdfStateForExpense(orgId, documentId!)).toBeNull();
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

  it("F4: a failed fetch without a link is not retried", async () => {
    await read(record({}, link));
    await db()
      .update(inboxItems)
      .set({ pdfState: "failed" })
      .where(eq(inboxItems.orgId, orgId));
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

describe("a corrected read of a booked record", () => {
  const differences = async () =>
    (await cards()).map(
      (c) =>
        (c.detailJson as { differences?: { field: string }[] }).differences,
    );
  const fields = async () =>
    (await differences()).map((d) => d!.map((x) => x.field));
  const setBill = (set: { number?: string; issueDate?: string }) =>
    db().update(documents).set(set).where(eq(documents.orgId, orgId));
  /** Refuses rows of `table` until the returned function is called. */
  async function refuseRows(table: "document" | "document_flag") {
    await db().execute(
      sql.raw(`create or replace function refuse_row() returns trigger
        language plpgsql as $$ begin raise 'refused'; end $$`),
    );
    await db().execute(
      sql.raw(`create trigger refuse_row before insert on ${table}
        for each row execute function refuse_row()`),
    );
    return () => db().execute(sql.raw(`drop trigger refuse_row on ${table}`));
  }

  it("keeps the correction when its booking fails, and books the new amount", async () => {
    await read(record({ issuerVat: null }));
    const allow = await refuseRows("document");
    await read(record(doubled));
    await allow();
    expect(await row()).toMatchObject({ amount: "248.00", toBeSettled: true });
    await sync();
    expect(await bills()).toMatchObject([{ payableTotal: "248.00" }]);
  });

  it("does not move past a correction it could not store", async () => {
    await read(record());
    const allow = await refuseRows("document_flag");
    m.received.mockResolvedValueOnce(page([record(doubled)]));
    expect((await sync()).status).toBe("partial");
    await allow();
    await read(record(doubled));
    expect(await cards()).toMatchObject([{ kind: "amount_mismatch" }]);
  });

  it.each([
    ["number", { aa: "7" }],
    ["currency", { currency: "USD" }],
    ["kind", { type: "5.1" }],
  ])("asks about a new %s alone", async (field, spec) => {
    await read(record());
    await refreshStoredRow(
      orgId,
      (await row()).id,
      field === "kind"
        ? { ...sourceOf(record()), kind: "credit_note" }
        : sourceOf(record(spec)),
    );
    expect(await fields()).toEqual([[field]]);
  });

  it("asks nothing when the read agrees with the document", async () => {
    await read(record());
    await setBill({ issueDate: "2026-03-11" });
    await read(record({ date: "2026-03-11" }));
    expect(await cards()).toEqual([]);
  });

  it("reads two spellings of one number as the same", async () => {
    await read(record());
    await setBill({ number: "a 0001" });
    await read(record({ date: "2026-03-11" }));
    expect(await fields()).toEqual([["date"]]);
  });

  it("asks about a VAT split that changed under the same total", async () => {
    await read(record());
    await read(record({ lines: [{ net: "110.00", vat: "14.00" }] }));
    expect(await fields()).toEqual([["vat"]]);
  });

  it("keeps asking about the day when the total goes back", async () => {
    await read(record());
    await read(record({ ...doubled, date: "2026-03-11" }));
    await read(record({ date: "2026-03-11" }));
    expect(await fields()).toEqual([["date"]]);
  });

  it("takes the new day with the lines on 'Use myDATA values'", async () => {
    await read(record());
    await read(record({ ...doubled, date: "2026-03-11" }));
    const [card] = await cards();
    const userId = `stored-${slug}`;
    await db()
      .insert(users)
      .values({ id: userId, name: "Person", email: `${userId}@example.com` });

    expect(
      await resolveFlag(orgId, card!.id, "use_source", fillMissingVat, {
        userId,
        expected: {
          expenseTotal: "124.00",
          expenseVat: "24.00",
          recordTotal: "248.00",
          recordVat: "48.00",
        },
      }),
    ).toEqual({ kind: "resolved" });

    expect(await bills()).toMatchObject([
      { issueDate: "2026-03-11", payableTotal: "248.00" },
    ]);
  });

  const refuseAmount = async () => {
    await db().execute(
      sql.raw(`create or replace function refuse_amount() returns trigger
        language plpgsql as $$ begin raise 'refused'; end $$`),
    );
    await db().execute(
      sql.raw(`create trigger refuse_amount before update on inbox_item
        for each row when (new.amount is distinct from old.amount)
        execute function refuse_amount()`),
    );
    return () => db().execute(sql`drop trigger refuse_amount on inbox_item`);
  };

  it("raises a card for a correction it cannot store, with no values button", async () => {
    await read(record());
    const allow = await refuseAmount();
    m.received.mockResolvedValueOnce(page([record(doubled)]));
    expect((await sync()).status).toBe("partial");
    expect(await row()).toMatchObject({ amount: "124.00" });
    expect(await cards()).toMatchObject([
      { kind: "amount_mismatch", detailJson: { documentAmount: "248.00" } },
    ]);
    const buttons = await cardButtons();
    expect(buttons).toContain("keep_mine");
    expect(buttons).not.toContain("use_source");

    // An answered card is not raised again by the next try.
    await db()
      .update(documentFlags)
      .set({ status: "dismissed" })
      .where(eq(documentFlags.orgId, orgId));
    await read(record(doubled));
    expect(await cards()).toMatchObject([{ status: "dismissed" }]);
    await allow();
  });

  const cardButtons = async () => {
    const views = await describeExceptions(
      orgId,
      await listExceptions(orgId),
      fillMissingVat,
    );
    return views.find((v) => v.flagKind === "amount_mismatch")!.buttons;
  };

  it("offers no values button while only the day is not stored", async () => {
    await read(record());
    await db().execute(
      sql.raw(`create or replace function refuse_day() returns trigger
        language plpgsql as $$ begin raise 'refused'; end $$`),
    );
    await db().execute(
      sql.raw(`create trigger refuse_day before update on inbox_item
        for each row when (new.issue_date is distinct from old.issue_date)
        execute function refuse_day()`),
    );
    await read(record({ date: "2026-03-11" }));
    await db().execute(sql`drop trigger refuse_day on inbox_item`);
    expect(await cardButtons()).not.toContain("use_source");
  });

  it("asks nothing about the number of our own sale, and no card is left", async () => {
    const ours = { series: "A", aa: "A 40" };
    const sale = async (spec: InvoiceSpec) => {
      m.transmitted.mockResolvedValueOnce(page([record(spec)]));
      await sync();
    };
    await sale(ours);
    await db()
      .update(documents)
      .set({
        number: "A 40",
        issuer: "opentab",
        origin: "manual",
        integration: null,
      })
      .where(eq(documents.orgId, orgId));
    await sale({ ...ours, ...doubled });
    const amountCards = async () =>
      (await cards()).filter((c) => c.kind === "amount_mismatch");
    const [card] = await amountCards();
    const { differences } = card!.detailJson as {
      differences: { field: string }[];
    };
    expect(differences.map((d) => d.field)).toEqual(["vat"]);
    await sale(ours);
    expect(await amountCards()).toEqual([]);
  });

  it("takes the new number on 'Use myDATA values', on a paid bill too", async () => {
    await read(record({ paymentTypes: ["7"] }));
    await read(record({ ...doubled, aa: "7", paymentTypes: ["7"] }));
    const [card] = await cards();
    const userId = `paid-${slug}`;
    await db()
      .insert(users)
      .values({ id: userId, name: "Person", email: `${userId}@example.com` });
    const [before] = await bills();

    expect(
      await resolveFlag(orgId, card!.id, "use_source", fillMissingVat, {
        userId,
        expected: {
          expenseTotal: "124.00",
          expenseVat: "24.00",
          recordTotal: "248.00",
          recordVat: "48.00",
        },
      }),
    ).toEqual({ kind: "resolved" });

    const [after] = await bills();
    expect(after!.number).not.toBe(before!.number);
    expect(after).toMatchObject({
      payableTotal: "248.00",
      paidTotal: before!.paidTotal === "0.00" ? "0.00" : "248.00",
    });
  });

  it("refuses a new day in a closed period and changes nothing", async () => {
    await read(record());
    await close();
    await read(record({ ...doubled, date: "2026-03-11" }));
    const [card] = await cards();
    const userId = `closed-${slug}`;
    await db()
      .insert(users)
      .values({ id: userId, name: "Person", email: `${userId}@example.com` });
    const before = await bills();

    expect(
      await resolveFlag(orgId, card!.id, "use_source", fillMissingVat, {
        userId,
        expected: {
          expenseTotal: "124.00",
          expenseVat: "24.00",
          recordTotal: "248.00",
          recordVat: "48.00",
        },
      }),
    ).toEqual({ kind: "unsupported", reason: "build_period_closed" });
    expect(await bills()).toEqual(before);
  });
});

describe("a sale cancelled and issued again under the same number", () => {
  const AGAIN = "400000000000002";
  const again = () => ({ ...invoice(AGAIN, { aa: "1" }) });
  const dead = () => ({ ...record(), cancelledByMark: CANCEL_MARK });
  const sale = async (...docs: ReturnType<typeof record>[]) => {
    m.transmitted.mockResolvedValueOnce(page(docs));
    await sync();
  };
  const sales = () => ({ ...context(), direction: "transmitted" as const });
  const expectLive = async () => {
    expect(await bills()).toMatchObject([{ status: "issued" }]);
    expect(await cards()).toEqual([]);
  };

  it("keeps the live sale when the cancelled copy is read after it", async () => {
    await sale(again());
    await sale(dead());
    await expectLive();
    await sync();
    await expectLive();
  });

  it("keeps it when the cancelled copy waited for a busy turn", async () => {
    const busy = { book: async () => ({ kind: "busy" as const }) };
    await expect(
      dispatchInvoice(
        { ...sales(), records: { ...records(orgId), ...busy } },
        dead(),
      ),
    ).rejects.toThrow();
    await dispatchInvoice(sales(), again());
    await sync();
    await expectLive();
  });

  it("keeps it when one of two live copies is cancelled, and voids on both", async () => {
    await sale(record());
    await sale(again());
    await cancel("transmitted");
    await expectLive();

    m.transmitted.mockResolvedValueOnce(
      page([], {
        cancelledInvoices: [
          {
            invoiceMark: AGAIN,
            cancellationMark: "400000000000098",
            cancellationDate: "2026-04-01",
          },
        ],
      }),
    );
    await sync();
    expect(await bills()).toMatchObject([{ status: "void" }]);
  });
});

describe("a cancellation next to a write that fails", () => {
  const dead = (spec: InvoiceSpec = {}) => ({
    ...record(spec),
    cancelledByMark: CANCEL_MARK,
  });
  const sales = () => ({ ...context(), direction: "transmitted" as const });
  async function refuse(table: string, when: string) {
    await db().execute(
      sql.raw(`create or replace function refuse_now() returns trigger
        language plpgsql as $$ begin raise 'refused'; end $$`),
    );
    await db().execute(
      sql.raw(`create trigger refuse_now before ${when} on ${table}
        for each row execute function refuse_now()`),
    );
    return () => db().execute(sql.raw(`drop trigger refuse_now on ${table}`));
  }

  it("voids a sale whose correction cannot be stored", async () => {
    await sold();
    const allow = await refuse("inbox_item", "update of amount");
    m.transmitted.mockResolvedValueOnce(page([dead(doubled)]));
    await sync();
    await allow();
    expect(await bills()).toMatchObject([{ status: "void" }]);
  });

  it("closes the amount card of the sale it voids", async () => {
    await sold();
    m.transmitted.mockResolvedValueOnce(page([record(doubled)]));
    await sync();
    expect(await cards()).toMatchObject([{ status: "open" }]);
    m.transmitted.mockResolvedValueOnce(page([dead(doubled)]));
    await sync();
    expect(await bills()).toMatchObject([{ status: "void" }]);
    expect(await cards()).toMatchObject([
      { kind: "amount_mismatch", status: "resolved" },
    ]);
  });

  it("voids on the next run what a crash after the booking left live", async () => {
    const crash = {
      cancel: async () => {
        throw new Error("crash");
      },
    };
    const ctx = { ...sales(), records: { ...records(orgId), ...crash } };
    await sold();
    // Without its record, the read is new and the booking links the sale.
    await db().delete(inboxItems).where(eq(inboxItems.orgId, orgId));
    await expect(dispatchInvoice(ctx, dead())).rejects.toThrow("crash");
    expect(await bills()).toMatchObject([{ status: "issued" }]);
    expect((await payload()).cancelledByMark).toBe(CANCEL_MARK);

    await sync();
    expect(await bills()).toMatchObject([{ status: "void" }]);
  });

  it("cards a record that gives up in the page of its cancellation", async () => {
    const allow = await refuse("document", "insert");
    let cursor = emptyCursor();
    for (let i = 0; i < 4; i++) cursor = recordAttempt(cursor, MARK);
    await processPage(
      context(),
      page([record()], {
        cancelledInvoices: [
          {
            invoiceMark: MARK,
            cancellationMark: CANCEL_MARK,
            cancellationDate: "2026-04-01",
          },
        ],
      }),
      cursor,
    );
    await allow();
    expect(await cards()).toMatchObject([{ kind: "cancelled_in_source" }]);
  });

  it.each(["busy", "failed"] as const)(
    "throws a %s cancellation to the loop",
    async (kind) => {
      const port = { cancel: async () => ({ kind }) };
      await sold();
      await expect(
        dispatchInvoice(
          { ...sales(), records: { ...records(orgId), ...port } },
          dead(),
        ),
      ).rejects.toThrow();
    },
  );

  it("stops the retry step at the first busy turn", async () => {
    await twoCancelled();
    const cancel = vi.fn(async () => ({ kind: "busy" as const }));
    await retryWaitingCancels(orgId, { ...records(orgId), cancel });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  /** Two linked records with a cancellation nothing has applied. */
  async function twoCancelled() {
    m.transmitted.mockResolvedValueOnce(
      page([record(), { ...invoice("400000000000002", { aa: "2" }) }]),
    );
    await sync();
    await db()
      .update(inboxItems)
      .set({
        rawPayloadJson: sql`${inboxItems.rawPayloadJson} || '{"cancelledByMark":"1"}'::jsonb`,
      })
      .where(eq(inboxItems.orgId, orgId));
  }
});
