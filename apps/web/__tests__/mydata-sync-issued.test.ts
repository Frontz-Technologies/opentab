import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { insertContact } from "./helpers/contact-tax";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  contacts,
  countryIntegrationSubmissions,
  creditNotes,
  documentFlags,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  invoiceSequences,
  invoices,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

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
const { ingestSourceRecord } = await import("../lib/documents");
const { toSourceRecord } = await import(`${base}/mapper`);
const { applyCancellation } = await import(`${base}/record-dispatch`);
const { emptyCounts } = await import(`${base}/counts`);
const { emptyCursor } = await import(`${base}/cursor`);
const { readSyncState, MYDATA_CONNECTOR } = await import(`${base}/sync-state`);
const { getOutputVat, getOutstanding, getRevenue } =
  await import("../lib/reports/queries");

const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};
const T = MYDATA_CONNECTOR.transmitted;
const year = new Date().getUTCFullYear();

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const issued = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { counterpartVat: "987654321", ...spec });

const invoiceRows = (org = orgId) =>
  db().select().from(invoices).where(eq(invoices.orgId, org));
const rows = (org = orgId) =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, org));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const counts = async () => {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, T),
      ),
    );
  return row?.c as Record<string, number>;
};
const sync = (trigger: "schedule" | "manual" = "schedule") =>
  runMydataSync(orgId, { trigger });

/** One issued page for the next run. */
const nextIssued = (...docs: ReturnType<typeof invoice>[]) =>
  m.transmitted.mockResolvedValueOnce(page(docs));

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `issued-sync-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
  delete process.env.MYDATA_SANDBOX_WRITE;
});

describe("issued sync is read only toward the tax authority", () => {
  it("only reads: both operations are the read operations, and nothing is submitted, numbered or sent", async () => {
    await db().insert(invoiceSequences).values({
      orgId,
      type: "invoice",
      prefix: "INV-",
      nextNumber: 5,
    });
    nextIssued(issued(1), issued(2, { series: "ΤΠΥ", aa: "77" }));
    await sync();

    expect(m.received.mock.calls.map((c) => c[1])).toEqual(["RequestDocs"]);
    expect(m.transmitted.mock.calls.map((c) => c[1])).toEqual([
      "RequestTransmittedDocs",
    ]);
    const all = await invoiceRows();
    expect(all.map((i) => i.invoiceNumber).sort()).toEqual([
      "A 0001",
      "ΤΠΥ 77",
    ]);
    expect(all.every((i) => i.origin === "external")).toBe(true);
    expect(all.every((i) => i.status === 2)).toBe(true);
    expect(
      await db()
        .select()
        .from(countryIntegrationSubmissions)
        .where(eq(countryIntegrationSubmissions.orgId, orgId)),
    ).toHaveLength(0);
    const [seq] = await db()
      .select()
      .from(invoiceSequences)
      .where(eq(invoiceSequences.orgId, orgId));
    expect(seq.nextNumber).toBe(5);
  });
});

describe("an invoice that exists already is linked, never made twice", () => {
  async function seedOwn(values: Partial<typeof invoices.$inferInsert>) {
    const [contact] = await db()
      .insert(contacts)
      .values({ orgId, displayName: "Own client" })
      .returning();
    const [row] = await db()
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        contactName: "Own client",
        issueDate: `${year}-03-10`,
        ...values,
      })
      .returning();
    return row;
  }

  it("an invoice issued here and sent to the tax authority comes back linked by its MARK", async () => {
    const mine = await seedOwn({
      status: 2,
      invoiceNumber: "INV-0001",
      total: "124.00",
      balance: "124.00",
    });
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
    nextIssued(issued(10));
    await sync();

    expect(await invoiceRows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({
      matchedInvoiceId: mine.id,
      linkMethod: "mark",
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
    });
    expect((await counts()).linked).toBe(1);
  });

  it("an invoice imported by CSV (same number, VAT number, total) is linked", async () => {
    const csv = await seedOwn({
      status: 2,
      invoiceNumber: "A-0011",
      contactVatNumber: "EL987654321",
      total: "124.00",
      taxAmount: "24.00",
      importIdempotencyKey: "csv-key-11",
    });
    nextIssued(issued(11));
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    expect((await rows())[0].matchedInvoiceId).toBe(csv.id);
  });

  it("the same number with another total is flagged and nothing is created", async () => {
    await seedOwn({
      status: 2,
      invoiceNumber: "A 0012",
      contactVatNumber: "987654321",
      total: "999.00",
    });
    nextIssued(issued(12));
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    expect((await flagRows())[0]).toMatchObject({ kind: "number_conflict" });
    expect((await counts()).flagged).toBe(1);
  });

  it("a run that repeats makes nothing new, and a document imported before is skipped", async () => {
    nextIssued(issued(13));
    await sync();
    const [first] = await invoiceRows();

    nextIssued(issued(13));
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    expect((await invoiceRows())[0].id).toBe(first.id);
    expect(await rows()).toHaveLength(1);
    expect((await counts()).skipped).toBe(1);
    expect((await counts()).created).toBe(0);
  });
});

describe("amounts equal the document's to the cent", () => {
  it("revenue, VAT per rate and what is still owed add up", async () => {
    // Doc A: 100.00 at 24% (VAT 24.00) + 50.00 at 13% (VAT 6.50) = 180.50.
    // Doc B: 200.00 at 24% (VAT 48.00) = 248.00, with 40.00 withheld, so the
    //        client still owes 208.00.
    // Doc C: retail receipt 10.00 + VAT 2.40 = 12.40, paid on the spot.
    // Revenue is net of VAT: 150.00 + 200.00 + 10.00 = 360.00. VAT 24%: base 310.00, VAT
    // 74.40. VAT 13%: base 50.00, VAT 6.50. Unpaid 180.50 + 208.00 = 388.50.
    nextIssued(
      issued(20, {
        lines: [
          { net: "100.00", vat: "24.00", cat: "1" },
          { net: "50.00", vat: "6.50", cat: "2" },
        ],
      }),
      issued(21, {
        lines: [{ net: "200.00", vat: "48.00", cat: "1" }],
        gross: "208.00",
        summary: { totalWithheldAmount: "40.00" },
      }),
      issued(22, {
        type: "11.1",
        counterpartVat: null,
        lines: [{ net: "10.00", vat: "2.40", cat: "1" }],
      }),
    );
    await sync();

    const start = new Date(Date.UTC(year, 0, 1));
    const end = new Date(Date.UTC(year, 11, 31));
    expect((await getRevenue(orgId, start, end, db())).total).toBeCloseTo(
      360,
      2,
    );
    const vat = await getOutputVat(orgId, start, end, db());
    expect(
      vat.map((r) => [
        r.rate,
        +r.taxableBase.toFixed(2),
        +r.vatAmount.toFixed(2),
      ]),
    ).toEqual([
      [24, 310, 74.4],
      [13, 50, 6.5],
    ]);
    const owed = await getOutstanding(orgId, db());
    expect(owed.total).toBeCloseTo(388.5, 2);
    expect(owed.count).toBe(2);

    const byNumber = Object.fromEntries(
      (await invoiceRows()).map((i) => [i.invoiceNumber, i]),
    );
    expect(byNumber["A 0020"]).toMatchObject({
      total: "180.50",
      balance: "180.50",
      status: 2,
    });
    expect(byNumber["A 0021"]).toMatchObject({
      total: "248.00",
      amountPaid: "40.00",
      balance: "208.00",
      status: 2,
    });
    expect(byNumber["A 0022"]).toMatchObject({
      total: "12.40",
      balance: "0.00",
      status: 4,
    });
  });
});

describe("cancelled at the tax authority", () => {
  const cancelEvent = (n: number) => ({
    invoiceMark: mark(n),
    cancellationMark: mark(n + 500),
    cancellationDate: `${year}-04-01`,
  });

  it("an external invoice becomes CANCELLED and leaves revenue and VAT", async () => {
    nextIssued(issued(30));
    await sync();
    m.transmitted.mockResolvedValueOnce(
      page([], { cancelledInvoices: [cancelEvent(30)] }),
    );
    await sync();

    const [inv] = await invoiceRows();
    expect(inv.status).toBe(5);
    const start = new Date(Date.UTC(year, 0, 1));
    const end = new Date(Date.UTC(year, 11, 31));
    expect((await getRevenue(orgId, start, end, db())).total).toBe(0);
    expect(await getOutputVat(orgId, start, end, db())).toEqual([]);
    expect(await getOutstanding(orgId, db())).toMatchObject({ count: 0 });
  });

  it("an invoice issued here is only flagged cancelled_in_source, and left as it is", async () => {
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
        status: 2,
        invoiceNumber: "INV-0031",
        issueDate: `${year}-03-10`,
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
        externalId: mark(31),
        status: 2,
      });
    nextIssued(issued(31));
    await sync();
    m.transmitted.mockResolvedValueOnce(
      page([], { cancelledInvoices: [cancelEvent(31)] }),
    );
    await sync();

    expect((await invoiceRows()).find((i) => i.id === mine.id)?.status).toBe(2);
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      kind: "cancelled_in_source",
      invoiceId: mine.id,
      status: "open",
    });

    // Seeing the cancellation again raises nothing new.
    m.transmitted.mockResolvedValueOnce(
      page([], { cancelledInvoices: [cancelEvent(31)] }),
    );
    await sync();
    expect(await flagRows()).toHaveLength(1);
  });

  it("a document that is cancelled when first seen is not created", async () => {
    nextIssued(issued(32, { cancelledByMark: mark(532) }));
    await sync();
    expect(await invoiceRows()).toHaveLength(0);
    expect((await rows())[0]).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "cancelled_in_source",
    });
  });

  it("a cancellation that reaches a stored issued row before its invoice exists is applied by the repair step, with no flag", async () => {
    await ingestSourceRecord(orgId, toSourceRecord(issued(34), "transmitted"));
    await applyCancellation(
      {
        orgId,
        direction: "transmitted",
        startDate: "2000-01-01",
        dryRun: false,
        counts: emptyCounts(),
      },
      cancelEvent(34),
      emptyCursor("2000-01-01", "production", "acct"),
    );
    expect(await flagRows()).toHaveLength(0);

    await sync();
    expect(await invoiceRows()).toHaveLength(0);
    expect(await flagRows()).toHaveLength(0);
    expect((await rows())[0]).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "cancelled_in_source",
    });
  });

  it("a cancellation that comes in the same page as its document is applied", async () => {
    m.transmitted.mockResolvedValueOnce(
      page([issued(33)], { cancelledInvoices: [cancelEvent(33)] }),
    );
    await sync();
    expect((await invoiceRows())[0].status).toBe(5);
  });

  describe("cancelled and sent again under the same number and total, in one page", () => {
    const resent = (n: number, extra: InvoiceSpec = {}) =>
      issued(n, { aa: "SAME-1", ...extra });
    const expectNoLiveInvoice = async (resentMark: number) => {
      const all = await invoiceRows();
      expect(all.filter((i) => i.status !== 5)).toHaveLength(0);
      expect(all).toHaveLength(1);
      const row = (await rows()).find(
        (r) => r.externalRef === mark(resentMark),
      );
      expect(row?.matchedInvoiceId ?? null).toBeNull();
      expect(
        (await flagRows()).filter((f) => f.kind === "number_conflict"),
      ).toHaveLength(1);
      const start = new Date(Date.UTC(year, 0, 1));
      const end = new Date(Date.UTC(year, 11, 31));
      expect((await getRevenue(orgId, start, end, db())).total).toBe(0);
    };

    it("stored earlier, the cancellation event comes in the page of the re-sent document", async () => {
      nextIssued(resent(40));
      await sync();
      m.transmitted.mockResolvedValueOnce(
        page([resent(41)], { cancelledInvoices: [cancelEvent(40)] }),
      );
      await sync();
      await expectNoLiveInvoice(41);
    });

    it.each([
      ["original first", [40, 41]],
      ["re-sent first", [41, 40]],
    ])(
      "both new in the page, %s, cancellation event after both",
      async (_name, order) => {
        m.transmitted.mockResolvedValueOnce(
          page(
            order.map((n) => resent(n)),
            { cancelledInvoices: [cancelEvent(40)] },
          ),
        );
        await sync();
        await expectNoLiveInvoice(41);
      },
    );

    it.each([
      ["original first", [40, 41]],
      ["re-sent first", [41, 40]],
    ])(
      "stored earlier and listed again as cancelled, %s",
      async (_name, order) => {
        nextIssued(resent(40));
        await sync();
        m.transmitted.mockResolvedValueOnce(
          page(
            order.map((n) =>
              n === 40 ? resent(40, { cancelledByMark: mark(540) }) : resent(n),
            ),
          ),
        );
        await sync();
        await expectNoLiveInvoice(41);
      },
    );
  });
});

describe("other issued documents", () => {
  it("a credit note of a type that is not built is stored for the user and never becomes an invoice", async () => {
    nextIssued(issued(40, { type: "8.5" }));
    await sync();
    expect(await invoiceRows()).toHaveLength(0);
    expect((await rows())[0]).toMatchObject({
      kind: "credit_note",
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
    });
  });

  it("a credit note OpenTab submitted itself is ignored as issued here", async () => {
    const [contact] = await db()
      .insert(contacts)
      .values({ orgId, displayName: "Own client" })
      .returning();
    const [note] = await db()
      .insert(creditNotes)
      .values({
        orgId,
        contactId: contact.id,
        contactName: "Own client",
        reason: "correction",
        issueDate: `${year}-03-10`,
      })
      .returning();
    await db()
      .insert(countryIntegrationSubmissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        creditNoteId: note.id,
        externalId: mark(41),
        status: 2,
      });
    nextIssued(issued(41, { type: "5.1" }));
    await sync();
    expect(await invoiceRows()).toHaveLength(0);
    expect((await rows())[0]).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "issued_here",
    });
  });

  it("a type that is not used is stored as ignored, and never throws", async () => {
    nextIssued(issued(42, { type: "9.3" }), issued(43, { type: "99.9" }));
    await sync();
    expect(await invoiceRows()).toHaveLength(0);
    expect((await rows()).map((r) => r.ignoreReason).sort()).toEqual([
      "type_not_used",
      "unknown_type",
    ]);
  });

  it("one document that always fails does not block the others", async () => {
    nextIssued(issued(44, { net: "99.00" }), issued(45));
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    const state = await readSyncState(orgId, T);
    expect(await counts()).toMatchObject({ created: 1 });
    expect(state?.cursor?.baselineMark).toBe(mark(45));
  });

  it("a half-finished row (stored, not built) is completed once by the next run", async () => {
    // A crash after the source row and before the invoice.
    const doc = issued(46);
    await ingestSourceRecord(orgId, toSourceRecord(doc, "transmitted"));
    expect(await invoiceRows()).toHaveLength(0);

    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
    });
  });

  it("a sandbox run counts what it would create and writes nothing", async () => {
    m.loadMydataConfig.mockResolvedValue({
      ...production,
      environment: "sandbox",
    });
    nextIssued(issued(47));
    await sync();
    expect(await invoiceRows()).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
    expect((await counts()).wouldCreate).toBe(1);
  });
});

describe("organisations stay apart", () => {
  it("a run for org A never uses or changes org B's invoices and contacts", async () => {
    const other = await seedOrg(db(), `issued-sync-b-${slug}`);
    const theirContact = await insertContact(
      db(),
      { orgId: other, displayName: "Theirs", countryCode: "GR" },
      { vatNumber: "987654321" },
    );
    const [theirs] = await db()
      .insert(invoices)
      .values({
        orgId: other,
        contactId: theirContact.id,
        contactName: "Theirs",
        status: 2,
        invoiceNumber: "A 0050",
        contactVatNumber: "987654321",
        issueDate: `${year}-03-10`,
        total: "124.00",
        balance: "124.00",
      })
      .returning();

    nextIssued(issued(50));
    await sync();

    const mine = await invoiceRows();
    expect(mine).toHaveLength(1);
    expect(mine[0].contactId).not.toBe(theirContact.id);
    expect(await invoiceRows(other)).toEqual([theirs]);
    expect(await rows(other)).toHaveLength(0);
    const theirContacts = await db()
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, other));
    expect(theirContacts).toEqual([theirContact]);
  });
});
