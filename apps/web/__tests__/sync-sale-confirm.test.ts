import type { SourceRecords } from "@opentab/country-kit";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { numberColumns } from "@/lib/books";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  activities,
  contacts,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentFlags,
  documents,
  organisations,
  inboxItems,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

// A MARK stated by a person is no proof; the sync that finds the document
// with that MARK, and agrees on number, date and total, confirms it.
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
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

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${base}/record-dispatch`);
const { records } = await import("./helpers/sync");
const { OrgLockTimeoutError } = await import("@/lib/inbox");
const { findSentCopy } = await import(`${base}/confirm-sent-copy`);
const { linkWaitingCredits } = await import(`${base}/repair`);
const { emptyCounts } = await import(`${base}/counts`);
const { findSubmittedSale } = await import("@/lib/inbox/match");

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const MARK = "400000000000040";
const QR = "https://example.test/qr/40";
const ctx = () => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  records: records(orgId),
  tried: new Set<string>(),
  counts: emptyCounts(),
});
/** What the authority returns for our own A 40, 124.00 on 2026-03-10, as OpenTab sends it. */
const record = (spec: InvoiceSpec = {}) => ({
  ...invoice(MARK, {
    counterpartVat: "987654321",
    date: "2026-03-10",
    aa: "A 40",
    series: "A",
    ...spec,
  }),
  qrCodeUrl: QR,
});
type Own = {
  kind?: "invoice" | "credit_note";
  number?: string;
  total?: string;
  org?: string;
};
/** An invoice OpenTab issued: A 40, 124.00, 2026-03-10. */
async function own(o: Own = {}) {
  const org = o.org ?? orgId;
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId: org, displayName: "Client SA" })
    .returning();
  const total = o.total ?? "124.00";
  const [doc] = await db()
    .insert(documents)
    .values({
      orgId: org,
      kind: o.kind ?? "invoice",
      direction: "sale",
      typeCode: o.kind === "credit_note" ? "381" : "380",
      ...(o.kind === "credit_note" ? { reason: "return" } : {}),
      origin: "manual",
      issuer: "opentab",
      status: "issued",
      ...numberColumns(o.number ?? "A 40"),
      contactId: contact.id,
      counterpartyName: "Client SA",
      counterpartyTaxId: "987654321",
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "recorded",
      lineNetTotal: "100.00",
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      taxInclusiveTotal: total,
      payableTotal: total,
    })
    .returning();
  return doc;
}
const attempt = (
  documentId: string,
  over: Partial<typeof submissions.$inferInsert> = {},
  org = orgId,
) =>
  db()
    .insert(submissions)
    .values({
      orgId: org,
      countryCode: "GR",
      kind: "mydata",
      documentId,
      status: STATUS.STATED,
      externalId: MARK,
      attemptCount: 1,
      ...over,
    })
    .returning();
const subs = () =>
  db().select().from(submissions).where(eq(submissions.orgId, orgId));
const history = () =>
  db().select().from(activities).where(eq(activities.orgId, orgId));
const flags = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const docs = () =>
  db().select().from(documents).where(eq(documents.orgId, orgId));

// The switch is on: the readers of the sync read `document` too.
beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-confirm-${++slug}`);
  await db()
    .update(organisations)
    .set({ taxId: "123456789" })
    .where(eq(organisations.id, orgId));
});

describe("a MARK stated by a person", () => {
  it("12: is no proof for matching an invoice or a credit note", async () => {
    const inv = await own();
    await attempt(inv.id);
    expect(await findSubmittedSale(db(), orgId, MARK, "invoice")).toBeNull();
    const cn = await own({ kind: "credit_note", number: "A 41" });
    await attempt(cn.id, { externalId: "400000000000041" });
    const creditOf = () =>
      findSubmittedSale(db(), orgId, "400000000000041", "credit_note");
    expect(await creditOf()).toBeNull();
    await db().update(submissions).set({ status: STATUS.CONFIRMED });
    expect(await findSubmittedSale(db(), orgId, MARK, "invoice")).toBe(inv.id);
    expect(await creditOf()).toBe(cn.id);
  });

  it("13: becomes CONFIRMED with the QR address and one history entry", async () => {
    const inv = await own();
    await attempt(inv.id);
    await dispatchInvoice(ctx(), record());
    expect((await subs())[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      qrUrl: QR,
    });
    const [row] = await db().select().from(inboxItems);
    expect(row.documentId).toBe(inv.id);
    expect(await docs()).toHaveLength(1);
    const h = await history();
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ entityId: inv.id, isSystem: true });
  });

  it("14: a repeat adds no second entry", async () => {
    await attempt((await own()).id);
    await dispatchInvoice(ctx(), record());
    await dispatchInvoice(ctx(), record());
    expect(await history()).toHaveLength(1);
  });

  it.each([
    ["number", { aa: "A 41" }],
    ["date", { date: "2026-03-11" }],
    ["total", { lines: [{ net: "100.00", vat: "13.00", cat: "2" }] }],
  ])(
    "15: another %s: stays stated, a card, nothing built",
    async (_n, spec) => {
      await attempt((await own()).id);
      await dispatchInvoice(ctx(), record(spec));
      expect((await subs())[0]).toMatchObject({ status: STATUS.STATED });
      expect(await flags()).toHaveLength(1);
      expect(await docs()).toHaveLength(1);
      expect(await history()).toHaveLength(0);
    },
  );

  it("16: an own send with no clear answer, found by number, is confirmed", async () => {
    const inv = await own();
    await attempt(inv.id, {
      status: STATUS.FAILED,
      externalId: null,
      errorCode: null,
    });
    await dispatchInvoice(ctx(), record());
    expect((await subs())[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      qrUrl: QR,
    });
  });

  it.each([
    ["invoice", "INV-2026-0040", "INV", "1.1"],
    ["credit_note", "CN-0040", "CN", "5.2"],
    ["invoice", "0040", "INV", "1.1"],
  ] as const)(
    "16a: an unclear %s %s is found under the series and number OpenTab sends",
    async (kind, number, series, type) => {
      await attempt((await own({ kind, number })).id, {
        status: STATUS.FAILED,
        externalId: null,
        errorCode: null,
      });
      await dispatchInvoice(ctx(), record({ series, aa: number, type }));
      expect((await subs())[0].status).toBe(STATUS.CONFIRMED);
      expect(await flags()).toHaveLength(0);
    },
  );

  it("13a: a stated MARK of a copy filed elsewhere, series and number apart, is confirmed", async () => {
    await attempt((await own()).id);
    await dispatchInvoice(ctx(), record({ series: "A", aa: "40" }));
    expect((await subs())[0].status).toBe(STATUS.CONFIRMED);
    expect(await flags()).toHaveLength(0);
  });

  it("16b: a refused send (a clear answer) is not confirmed by number", async () => {
    const inv = await own();
    await attempt(inv.id, {
      status: STATUS.FAILED,
      externalId: null,
      errorCode: "rejected",
      attemptCount: 1,
      responseJson: { error: "no" },
    });
    await dispatchInvoice(ctx(), record()).catch(() => undefined);
    expect((await subs())[0].status).toBe(STATUS.FAILED);
  });

  it("17: two candidates: nothing is confirmed", async () => {
    for (const number of ["A 40", "A  40"]) {
      const d = await own({ number });
      await attempt(d.id, {
        status: STATUS.FAILED,
        externalId: null,
        errorCode: null,
      });
    }
    await dispatchInvoice(ctx(), record()).catch(() => undefined);
    expect((await subs()).map((s) => s.status)).toEqual([
      STATUS.FAILED,
      STATUS.FAILED,
    ]);
  });

  it("18: another organisation's document is never touched", async () => {
    const other = await seedOrg(db(), `sale-confirm-other-${++slug}`);
    const d = await own({ org: other });
    await attempt(d.id, {}, other);
    await dispatchInvoice(ctx(), record());
    const [theirs] = await db()
      .select()
      .from(submissions)
      .where(eq(submissions.orgId, other));
    expect(theirs.status).toBe(STATUS.STATED);
  });

  it("19: a stated credit note is confirmed the same way", async () => {
    const cn = await own({ kind: "credit_note" });
    await attempt(cn.id);
    await dispatchInvoice(ctx(), record({ type: "5.1" }));
    expect((await subs())[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      qrUrl: QR,
    });
  });

  const unclear = { status: STATUS.FAILED, externalId: null, errorCode: null };

  it("21: cancelled at the source: nothing is confirmed, a card, never sendable by itself", async () => {
    const stated = await own();
    await attempt(stated.id);
    await dispatchInvoice(
      ctx(),
      record({ cancelledByMark: "500000000000001" }),
    );
    expect((await subs())[0].status).toBe(STATUS.STATED);
    expect(await flags()).toMatchObject([{ kind: "cancelled_in_source" }]);
    expect(await history()).toHaveLength(0);
  });

  it("21b: an unclear send that is cancelled at the source stays unclear", async () => {
    await attempt((await own()).id, unclear);
    await dispatchInvoice(
      ctx(),
      record({ cancelledByMark: "500000000000001" }),
    );
    expect((await subs())[0].status).toBe(STATUS.FAILED);
    expect(await flags()).toMatchObject([{ kind: "cancelled_in_source" }]);
  });

  it("22: another attempt holds the MARK: not confirmed, a card", async () => {
    const mine = await own();
    await attempt(mine.id);
    const other = await own({ number: "B 7" });
    await attempt(other.id, { status: STATUS.CONFIRMED });
    await dispatchInvoice(ctx(), record());
    expect((await subs()).find((s) => s.documentId === mine.id)!.status).toBe(
      STATUS.STATED,
    );
    expect(await flags()).toMatchObject([{ kind: "number_conflict" }]);
    // Linked at once to the document that holds the MARK.
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, orgId));
    expect(row.documentId).toBe(other.id);
  });

  it("22b: a source record linked to another document holds the MARK: a card", async () => {
    const mine = await own();
    await attempt(mine.id, unclear);
    const other = await own({ number: "B 7" });
    await db().insert(inboxItems).values({
      orgId,
      kind: "invoice",
      direction: "sale",
      source: "mydata_transmitted",
      externalRef: MARK,
      status: 2,
      documentId: other.id,
    });
    await dispatchInvoice(ctx(), record());
    expect((await subs())[0].status).toBe(STATUS.FAILED);
    expect(await flags()).toMatchObject([{ kind: "number_conflict" }]);
  });

  it("a statement a newer attempt replaced is no copy to intake either", async () => {
    const mine = await own();
    await attempt(mine.id, { createdAt: new Date(0) });
    await attempt(mine.id, {
      status: STATUS.FAILED,
      externalId: null,
      errorCode: "101",
    });
    expect(await findSentCopy(db(), orgId, record(), "invoice")).toStrictEqual({
      kind: "none",
    });
  });

  it("23: an unclear send found by a number that only looks alike: a card", async () => {
    await attempt((await own({ number: "A 0040" })).id, unclear);
    await dispatchInvoice(ctx(), record());
    expect((await subs())[0].status).toBe(STATUS.FAILED);
    expect(await flags()).toMatchObject([{ kind: "number_conflict" }]);
  });

  it("23b: another client's tax number, or another issuer: not confirmed", async () => {
    await attempt((await own()).id, unclear);
    await dispatchInvoice(ctx(), record({ counterpartVat: "111111111" }));
    expect((await subs())[0].status).toBe(STATUS.FAILED);
    await dispatchInvoice(ctx(), record({ issuerVat: "999999999" }));
    expect((await subs())[0].status).toBe(STATUS.FAILED);
  });
});

const unclearSend = {
  status: STATUS.FAILED,
  externalId: null,
  errorCode: null,
};
const OLD = new Date(Date.now() - 60 * 60_000);
/** The step that closes every sync run. */
const endOfRun = () => linkWaitingCredits(orgId, records(orgId));

describe("the type of the record is the type OpenTab sends", () => {
  it.each(["2.1", "1.2", "11.1"])(
    "38: an unclear send found by number with type %s is not confirmed",
    async (type) => {
      await attempt((await own()).id, unclearSend);
      await dispatchInvoice(ctx(), record({ type }));
      await endOfRun();
      expect((await subs())[0].status).toBe(STATUS.FAILED);
      expect(await flags()).toMatchObject([{ kind: "number_conflict" }]);
    },
  );

  it("39: a credit note with no one parent is sent as 5.2: a record of 5.1 is not confirmed", async () => {
    await attempt((await own({ kind: "credit_note" })).id, unclearSend);
    await dispatchInvoice(ctx(), record({ type: "5.1" }));
    await endOfRun();
    expect((await subs())[0].status).toBe(STATUS.FAILED);
    expect(await flags()).toMatchObject([{ kind: "number_conflict" }]);
  });
});

describe("the step at the end of a run", () => {
  const pending = { status: STATUS.PENDING, externalId: null, errorCode: null };
  const kinds = [
    ["invoice", "1.1"],
    ["credit_note", "5.2"],
  ] as const;

  it.each(kinds)(
    "40: a %s still pending when its record was read is confirmed at the end",
    async (kind, type) => {
      const d = await own({ kind });
      await attempt(d.id, { ...pending, updatedAt: OLD });
      await dispatchInvoice(ctx(), record({ type }));
      expect((await subs())[0].status).toBe(STATUS.PENDING);
      await endOfRun();
      expect((await subs())[0]).toMatchObject({
        status: STATUS.CONFIRMED,
        externalId: MARK,
      });
      expect(await docs()).toHaveLength(1);
      expect(await history()).toHaveLength(1);
      await endOfRun();
      expect(await history()).toHaveLength(1);
    },
  );

  it.each(kinds)(
    "41: a MARK a person states for a %s after the record was read is confirmed at the end",
    async (kind, type) => {
      const d = await own({ kind });
      await attempt(d.id, { ...pending, updatedAt: OLD });
      await dispatchInvoice(ctx(), record({ type }));
      await db().update(submissions).set({
        status: STATUS.STATED,
        externalId: MARK,
        updatedAt: new Date(),
      });
      await endOfRun();
      expect((await subs())[0]).toMatchObject({
        status: STATUS.CONFIRMED,
        qrUrl: QR,
      });
    },
  );

  it("42: a send that is not stale yet is left alone", async () => {
    await attempt((await own()).id, pending);
    await dispatchInvoice(ctx(), record());
    await endOfRun();
    expect((await subs())[0].status).toBe(STATUS.PENDING);
  });

  it("42b: another organisation's attempt is never touched", async () => {
    const other = await seedOrg(db(), `sale-confirm-other-${++slug}`);
    const d = await own({ org: other });
    await attempt(d.id, { ...pending, updatedAt: OLD }, other);
    await dispatchInvoice(ctx(), record());
    await endOfRun();
    const [theirs] = await db()
      .select()
      .from(submissions)
      .where(eq(submissions.orgId, other));
    expect(theirs.status).toBe(STATUS.PENDING);
  });
});

describe("a command the sync need not run", () => {
  const pending = { status: STATUS.PENDING, externalId: null, errorCode: null };

  it("a busy turn ends the confirmations", async () => {
    for (const [aa, mark] of [
      ["A 40", MARK],
      ["A 41", "400000000000041"],
    ]) {
      await attempt((await own({ number: aa })).id, {
        ...pending,
        updatedAt: new Date(0),
      });
      await dispatchInvoice(ctx(), { ...record({ aa }), mark });
    }
    const confirmSent = vi.fn(async () => ({ kind: "busy" as const }));

    await linkWaitingCredits(orgId, { ...records(orgId), confirmSent });
    expect(confirmSent).toHaveBeenCalledTimes(1);
  });

  it("a busy confirmation after the booking is thrown", async () => {
    await attempt((await own()).id);
    const confirmSent = vi.fn(async () => ({ kind: "busy" as const }));

    await expect(
      dispatchInvoice(
        { ...ctx(), records: { ...records(orgId), confirmSent } },
        record({ aa: "A 99" }),
      ),
    ).rejects.toThrow(OrgLockTimeoutError);
  });

  it("the booking that linked our copy is not confirmed a second time", async () => {
    await attempt((await own()).id);
    const confirmSent = vi.fn(records(orgId).confirmSent);

    await dispatchInvoice(
      { ...ctx(), records: { ...records(orgId), confirmSent } },
      record(),
    );
    expect((await subs())[0].status).toBe(STATUS.CONFIRMED);
    expect(confirmSent).not.toHaveBeenCalled();
  });
});

describe("our own document that the record cancels", () => {
  const cancelledRecord = (spec: InvoiceSpec = {}) =>
    record({ cancelledByMark: "500000000000001", ...spec });

  it.each([
    ["invoice", "1.1"],
    ["credit_note", "5.2"],
  ] as const)(
    "46: a void %s: the attempt is CANCELLED with the MARK, the row is linked, no card",
    async (kind, type) => {
      const d = await own({ kind });
      await attempt(d.id, { status: STATUS.STATED });
      await db().update(documents).set({ status: "void" });
      await dispatchInvoice(ctx(), cancelledRecord({ type }));
      await endOfRun();
      expect((await subs())[0]).toMatchObject({
        status: STATUS.CANCELLED,
        externalId: MARK,
      });
      const [row] = await db()
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.orgId, orgId));
      expect(row.documentId).toBe(d.id);
      expect(await flags()).toEqual([]);
      expect(await docs()).toHaveLength(1);
    },
  );

  it("46b: a void invoice with an unclear send is settled the same way", async () => {
    const d = await own();
    await attempt(d.id, unclearSend);
    await db().update(documents).set({ status: "void" });
    await dispatchInvoice(ctx(), cancelledRecord());
    await endOfRun();
    expect((await subs())[0].status).toBe(STATUS.CANCELLED);
    expect(await flags()).toEqual([]);
  });

  it("48: a document that is not void keeps its attempt and gets one card", async () => {
    await attempt((await own()).id, { status: STATUS.STATED });
    await dispatchInvoice(ctx(), cancelledRecord());
    await endOfRun();
    expect((await subs())[0].status).toBe(STATUS.STATED);
    expect(await flags()).toMatchObject([{ kind: "cancelled_in_source" }]);
  });

  it("48b: a record already stored gets its card with our document", async () => {
    const port = (kind: "unchanged" | "unmatched") => ({
      ...records(orgId),
      book: async (inboxItemId: string) => ({ kind, inboxItemId }),
      correct: async (inboxItemId: string) => ({ kind, inboxItemId }),
      cancel: async () => ({ kind: "unchanged" as const }),
    });
    await dispatchInvoice(
      { ...ctx(), records: port("unchanged") },
      record({ lines: [{ net: "200.00", vat: "48.00", cat: "1" }] }),
    );
    const d = await own();
    await attempt(d.id, { status: STATUS.STATED });
    // The booking runs first: an open card would stop it.
    const atBooking: number[] = [];
    const booking = port("unmatched");
    await dispatchInvoice(
      {
        ...ctx(),
        records: {
          ...booking,
          // The real write stores the new read, which the card is judged on.
          correct: async (...args: Parameters<SourceRecords["correct"]>) => {
            atBooking.push((await flags()).length);
            return records(orgId).correct(...args);
          },
        },
      },
      cancelledRecord(),
    );
    expect(atBooking).toEqual([0]);
    const cards = (await flags()).filter(
      (f) => f.kind === "cancelled_in_source",
    );
    expect(cards).toMatchObject([{ documentId: d.id }]);
  });

  it("49: a cancelled record of another client does not touch an own number that only looks alike", async () => {
    await attempt((await own({ number: "A 0040" })).id, unclearSend);
    await dispatchInvoice(
      ctx(),
      cancelledRecord({ counterpartVat: "111111111" }),
    );
    await endOfRun();
    expect((await subs())[0].status).toBe(STATUS.FAILED);
    const onOurs = (await flags()).filter((f) => f.documentId !== null);
    expect(onOurs).toMatchObject([{ kind: "number_conflict" }]);
  });

  it("42c: an answer that changed the attempt since it was read is not overwritten", async () => {
    const d = await own();
    const [seen] = await attempt(d.id, { status: STATUS.STATED });
    await db()
      .update(submissions)
      .set({ status: STATUS.FAILED, externalId: null, errorCode: "rejected" });
    const { settleSentCopy } = await import(`${base}/confirm-sent-copy`);
    const done = await settleSentCopy(
      db(),
      orgId,
      { doc: d, sub: seen, via: "stated" },
      record(),
      "confirmed",
    );
    expect(done).toBe("skipped");
    expect((await subs())[0].status).toBe(STATUS.FAILED);
    expect(await history()).toHaveLength(0);
  });
});
