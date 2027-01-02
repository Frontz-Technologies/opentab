import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { purchasesOf, purchaseLines, seedBill } from "./helpers/purchase-view";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  countryIntegrationSubmissions,
  documentFlags,
  documents,
  inboxItems,
} from "@opentab/db/schema";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  token,
  type InvoiceSpec,
  refuseStoring,
} from "./helpers/mydata-sync-fixtures";

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    requestPage: vi.fn(),
    transmitted: vi.fn(),
    loadMydataConfig: vi.fn(),
    fx: vi.fn(),
    // The first `free` turns are given, the next `busy` ones time out.
    turn: { free: 0, busy: 0 },
  },
}));

vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      if (m.turn.free-- <= 0 && m.turn.busy-- > 0) {
        throw new real.OrgLockTimeoutError();
      }
      return real.takeOrgTurn(...args);
    },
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
  columnRate: (r: number) => r.toFixed(8),
  getFxRateWithFallback: m.fx,
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => {
  const actual = await orig<typeof import("@opentab/country-gr/mydata")>();
  return {
    ...actual,
    REQUEST_LIMITS: { ...actual.REQUEST_LIMITS, defaultMaxPages: 3 },
    requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
      op === "RequestTransmittedDocs"
        ? m.transmitted(c, op, q)
        : m.requestPage(c, op, q),
  };
});

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { records, runMydataSync } = await import("./helpers/sync");
const { setStartDate } = await import(`${base}/start-date`);
const { dispatchInvoice } = await import(`${base}/record-dispatch`);
const { emptyCounts } = await import(`${base}/counts`);
const { MydataInboundError } = await import("@opentab/country-gr/mydata");
const { readSyncState, saveCursor, MYDATA_CONNECTOR } = await import(
  `${base}/sync-state`
);
const { accountKeyFor, emptyCursor } = await import(`${base}/cursor`);

const R = MYDATA_CONNECTOR.received;
const YEAR = new Date().getUTCFullYear();
const TODAY = new Date().toISOString().slice(0, 10);
const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};

let teardown: () => Promise<void>;
let orgId: string;
let slugCounter = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const inv = (n: number, spec: InvoiceSpec = {}) => invoice(mark(n), spec);
/** A foreign amount waits for its rate. */
const foreign = (n: number) => inv(n, { currency: "USD" });

async function rows() {
  return db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
}
async function expenseRows() {
  return purchasesOf(db(), orgId);
}
async function cursor() {
  return (await readSyncState(db(), orgId, R))?.cursor ?? null;
}
const sync = (trigger: "schedule" | "manual" | "continue" = "schedule") =>
  runMydataSync(orgId, { trigger });

async function counts() {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, R),
      ),
    );
  return row?.c as ReturnType<typeof emptyCounts>;
}

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

describe("runMydataSync", () => {
  beforeEach(async () => {
    orgId = await seedOrg(db(), `sync-${++slugCounter}`);
    m.requestPage.mockReset();
    m.transmitted.mockReset();
    m.transmitted.mockResolvedValue(page([]));
    m.loadMydataConfig.mockReset();
    m.loadMydataConfig.mockResolvedValue(production);
    m.fx.mockReset();
    m.fx.mockResolvedValue({ rate: 1 });
    delete process.env.MYDATA_SANDBOX_WRITE;
  });

  it("AC-1: stores one row per MARK and one expense per invoice, with the VAT split; a rerun creates nothing", async () => {
    const mixed = inv(1, {
      lines: [
        { net: "100.00", vat: "24.00", cat: "1" },
        { net: "50.00", vat: "6.50", cat: "2" },
        { net: "10.00", vat: "0.00", cat: "7" },
      ],
    });
    m.requestPage
      .mockResolvedValueOnce(page([mixed], { continuation: token(1) }))
      .mockResolvedValueOnce(page([inv(2), inv(3)]));
    const result = await sync();
    expect(result).toEqual({ status: "completed", more: false });
    expect(await rows()).toHaveLength(3);
    const exps = await expenseRows();
    expect(exps).toHaveLength(3);
    const big = exps.find((e) => e.total === "190.50")!;
    expect(big.origin).toBe("integration");
    const items = await purchaseLines(db(), big.id);
    expect(
      items.map((i) => [i.taxRate, i.netAmount, i.taxAmount]).sort(),
    ).toEqual([
      ["0.00", "10.00", "0.00"],
      ["13.00", "50.00", "6.50"],
      ["24.00", "100.00", "24.00"],
    ]);
    // Every row is linked to its expense.
    for (const r of await rows()) expect(r.documentId).not.toBeNull();
    expect((await counts()).created).toBe(3);

    // Rerun with the same pages: nothing new.
    m.requestPage
      .mockResolvedValueOnce(page([mixed], { continuation: token(1) }))
      .mockResolvedValueOnce(page([inv(2), inv(3)]));
    // The baseline moved, so AADE would send nothing; a stale replay is also safe.
    await sync();
    expect(await rows()).toHaveLength(3);
    expect(await expenseRows()).toHaveLength(3);
    expect((await counts()).created).toBe(0);
  });

  it("AC-2: a failed page 2 keeps page 1, resumes from the saved token and ends each MARK once", async () => {
    m.requestPage
      .mockResolvedValueOnce(page([inv(1)], { continuation: token(1) }))
      .mockRejectedValueOnce(new MydataInboundError("timeout"));
    await expect(sync()).rejects.toMatchObject({ code: "timeout" });
    const c = await cursor();
    expect(c?.baselineMark).toBe("0");
    expect(c?.continuation?.nextPartitionKey).toBe("pk1");
    expect(await rows()).toHaveLength(1);
    expect((await readSyncState(db(), orgId, R))?.lastError).toBe("timeout");

    m.requestPage.mockResolvedValueOnce(page([inv(2)]));
    await sync();
    const call = m.requestPage.mock.calls.at(-1)!;
    expect(call[2].continuation).toEqual(token(1));
    expect(call[2].mark).toBe("0");
    expect(await rows()).toHaveLength(2);
    expect(await expenseRows()).toHaveLength(2);
    expect((await cursor())?.baselineMark).toBe(mark(2));
  });

  it("AC-2: a run that stops after the source row is completed by the next run, with no second expense", async () => {
    // No rate yet: the row is stored and stays to be settled.
    m.fx.mockRejectedValueOnce(new Error("rates unavailable"));
    m.requestPage.mockResolvedValueOnce(page([foreign(1)]));
    await sync();
    let [row] = await rows();
    expect(row.documentId).toBeNull();
    expect(await expenseRows()).toHaveLength(0);
    expect((await counts()).failed).toEqual([]);
    // The row exists, so the baseline moved on.
    expect((await cursor())?.baselineMark).toBe(mark(1));

    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    [row] = await rows();
    expect(row.documentId).not.toBeNull();
    expect(await expenseRows()).toHaveLength(1);
    expect((await cursor())?.attempts).toEqual({});

    // The same MARK comes back on a later page: still one expense.
    m.requestPage.mockResolvedValueOnce(page([foreign(1)]));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
  });

  it("two expense builds for one MARK give one expense (idempotency key)", async () => {
    m.requestPage.mockResolvedValue(page([inv(1)]));
    await sync();
    // Simulate a crash after the expense but before anything else: unlink the
    // row, as if the link step never ran. The key stops a second expense.
    await db()
      .update(inboxItems)
      .set({ documentId: null, status: 1, toBeSettled: true })
      .where(eq(inboxItems.orgId, orgId));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
    const [row] = await rows();
    expect(row.documentId).toBe((await expenseRows())[0].id);
  });

  it("AC-6: credit notes of types we do not build are parked, never an expense, and the repair step leaves them alone", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([
        inv(1, { type: "14.31" }),
        inv(2, { type: "13.31" }),
        inv(3, { type: "8.5" }),
      ]),
    );
    await sync();
    const all = await rows();
    expect(all).toHaveLength(3);
    for (const r of all) {
      expect(r.status).toBe(1);
      expect(r.kind).toBe("supplier_credit");
      expect(r.documentId).toBeNull();
    }
    expect(await expenseRows()).toHaveLength(0);
    expect((await counts()).unmatched).toBe(3);
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
  });

  it("AC-6: a credit note that is one of our own submissions is ignored as issued here", async () => {
    const cn = await seedSaleDocument(db(), orgId, {
      kind: "credit_note",
      number: null,
      status: "draft",
      issueDate: `${YEAR}-04-01`,
    });
    await db()
      .insert(countryIntegrationSubmissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        documentId: cn,
        externalId: mark(7),
      });
    const ctx = {
      orgId,
      direction: "transmitted" as const,
      startDate: `${YEAR}-01-01`,
      dryRun: false,
      records: records(orgId),
      tried: new Set<string>(),
      counts: emptyCounts(),
    };
    await dispatchInvoice(ctx, inv(7, { type: "5.1" }));
    await dispatchInvoice(ctx, inv(8, { type: "8.5" }));
    const stored = await rows();
    const own = stored.find((r) => r.externalRef === mark(7))!;
    const other = stored.find((r) => r.externalRef === mark(8))!;
    expect(own).toMatchObject({ status: 2, documentId: cn });
    expect(other.status).toBe(1);
    expect(ctx.counts.linked).toBe(1);
  });

  it("AC-7: self-recorded types stay unmatched and are never drafted; unused and unknown types and events are ignored", async () => {
    m.requestPage.mockResolvedValueOnce(
      page(
        [
          inv(1, { type: "13.1" }),
          inv(2, { type: "14.1" }),
          inv(3, { type: "15.1" }),
          inv(4, { type: "16.1" }),
          inv(5, { type: "17.1" }),
          inv(6, { type: "9.3" }),
          inv(7, { type: "99.9" }),
        ],
        {
          incomeClassifications: [
            { invoiceMark: mark(1), classificationMark: mark(20) },
          ] as never,
          paymentMethods: [
            { invoiceMark: mark(1), paymentMethodMark: mark(21) },
          ] as never,
        },
      ),
    );
    await sync();
    const byRef = new Map((await rows()).map((r) => [r.externalRef, r]));
    for (const n of [1, 2, 3, 4]) {
      const r = byRef.get(mark(n))!;
      expect(r.status).toBe(1);
      expect(r.documentId).toBeNull();
    }
    expect(byRef.get(mark(5))!.ignoreReason).toBe("type_not_used");
    expect(byRef.get(mark(6))!.ignoreReason).toBe("type_not_used");
    expect(byRef.get(mark(7))!.ignoreReason).toBe("unknown_type");
    expect(await expenseRows()).toHaveLength(0);
    const c = await counts();
    expect(c.ignored.type_not_used).toBe(2);
    expect(c.ignored.unknown_type).toBe(1);
    expect(c.ignored.event_not_used).toBe(2);
    expect(c.unmatched).toBe(4);
    // A later run does not draft them either.
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
  });

  it("AC-7: a self-recorded record that matches an existing expense exactly links by itself", async () => {
    await seedBill(db(), orgId, {
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      total: "124.00",
      expenseDate: `${YEAR}-03-10`,
    });
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { type: "13.1", aa: "0001" })]),
    );
    await sync();
    const [r] = await rows();
    expect(r.status).toBe(2);
    expect(await expenseRows()).toHaveLength(1);
  });

  it("an unsupported currency stays unmatched and is not repaired into a draft", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { currency: "ZZZ" }), inv(2)]),
    );
    await sync();
    const byRef = new Map((await rows()).map((r) => [r.externalRef, r]));
    expect(byRef.get(mark(1))!.status).toBe(1);
    expect(byRef.get(mark(2))!.documentId).not.toBeNull();
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
  });

  it("AC-8: a cancellation of a linked expense raises one flag; a cancelled document that arrives later is flagged on creation", async () => {
    m.requestPage.mockResolvedValueOnce(page([inv(1)]));
    await sync();
    const event = {
      invoiceMark: mark(1),
      cancellationMark: mark(50),
      cancellationDate: `${YEAR}-03-12`,
    };
    m.requestPage.mockResolvedValueOnce(
      page([], { cancelledInvoices: [event] }),
    );
    await sync();
    m.requestPage.mockResolvedValueOnce(
      page([], { cancelledInvoices: [event] }),
    );
    await sync();
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags).toHaveLength(1);
    expect(flags[0].kind).toBe("cancelled_in_source");
    expect(flags[0].documentId).not.toBeNull();

    // The event is on an earlier page than its document: the document says it
    // was cancelled, so it is flagged as soon as it exists.
    m.requestPage.mockResolvedValueOnce(
      page([], {
        cancelledInvoices: [
          { ...event, invoiceMark: mark(2), cancellationMark: mark(51) },
        ],
        continuation: token(1),
      }),
    );
    m.requestPage.mockResolvedValueOnce(
      page([inv(2, { cancelledByMark: mark(51) })]),
    );
    await sync();
    // A document that is already cancelled when first seen is never drafted:
    // the supplier normally reissues it. It is stored ignored, with no flag.
    const after = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(after).toHaveLength(1);
    expect(await expenseRows()).toHaveLength(1);
    const second = (await rows()).find((r) => r.externalRef === mark(2))!;
    expect(second.status).toBe(3);
    expect(second.ignoreReason).toBe("cancelled_in_source");
  });

  it("AC-8: a cancelled document replayed after its flag was lost is flagged again", async () => {
    await seedBill(db(), orgId, {
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      total: "124.00",
      expenseDate: `${YEAR}-03-10`,
    });
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { cancelledByMark: mark(51) })]),
    );
    await sync();
    const flagsOf = () =>
      db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
    expect(await flagsOf()).toHaveLength(1);
    // A crash between the link and the flag would leave no flag behind.
    await db().delete(documentFlags).where(eq(documentFlags.orgId, orgId));
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { cancelledByMark: mark(51) })]),
    );
    await sync();
    const again = await flagsOf();
    expect(again).toHaveLength(1);
    expect(again[0].kind).toBe("cancelled_in_source");
    expect(await expenseRows()).toHaveLength(1);
  });

  it("repair links an unlinked row to an existing matching expense and builds no second one", async () => {
    m.requestPage.mockResolvedValueOnce(page([inv(1)]));
    await sync();
    const [exp] = await expenseRows();
    // The user's own expense, as if entered by hand before the row was linked.
    await db()
      .update(documents)
      .set({ origin: "manual", integration: null, importIdempotencyKey: null })
      .where(eq(documents.id, exp.id));
    await db()
      .update(inboxItems)
      .set({ documentId: null, status: 1, toBeSettled: true })
      .where(eq(inboxItems.orgId, orgId));
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
    const [row] = await rows();
    expect(row.documentId).toBe(exp.id);
  });

  it("AC-8: a stored row cancelled before its expense exists is never built", async () => {
    m.fx.mockRejectedValueOnce(new Error("rates unavailable"));
    m.requestPage.mockResolvedValueOnce(page([foreign(1)]));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    m.requestPage.mockResolvedValueOnce(
      page([], {
        cancelledInvoices: [
          {
            invoiceMark: mark(1),
            cancellationMark: mark(60),
            cancellationDate: `${YEAR}-03-12`,
          },
        ],
      }),
    );
    await sync();
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags).toHaveLength(0);
    expect(await expenseRows()).toHaveLength(0);
    expect((await rows())[0].ignoreReason).toBe("cancelled_in_source");
  });

  describe("AC-8: a cancellation of a stored row that no expense will be built for", () => {
    const cancel = (n: number) =>
      page([], {
        cancelledInvoices: [
          {
            invoiceMark: mark(n),
            cancellationMark: mark(70),
            cancellationDate: `${YEAR}-03-12`,
          },
        ],
      });
    const flagsOf = () =>
      db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));

    it("a type that is never drafted gets one cancelled_in_source flag on the source row", async () => {
      m.requestPage.mockResolvedValueOnce(page([inv(1, { type: "3.1" })]));
      await sync();
      expect(await flagsOf()).toHaveLength(0);
      m.requestPage.mockResolvedValueOnce(cancel(1));
      await sync();
      m.requestPage.mockResolvedValueOnce(cancel(1));
      await sync();
      const flags = await flagsOf();
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({
        kind: "cancelled_in_source",
        documentId: null,
      });
      expect(flags[0].inboxItemId).toBe((await rows())[0].id);
    });

    it("a document that arrives already cancelled, of a type never drafted, is flagged at once", async () => {
      m.requestPage.mockResolvedValueOnce(
        page([inv(1, { type: "3.1", cancelledByMark: mark(70) })]),
      );
      await sync();
      expect((await flagsOf()).map((f) => f.kind)).toEqual([
        "cancelled_in_source",
      ]);
    });

    it("a row that gave up after five tries gets the flag when its document is cancelled later", async () => {
      m.requestPage.mockResolvedValueOnce(page([inv(1, { net: "90.00" })]));
      await sync();
      for (let i = 0; i < 5; i++) {
        m.requestPage.mockResolvedValueOnce(page([]));
        await sync();
      }
      expect((await cursor())?.attempts[mark(1)]).toBe(5);
      m.requestPage.mockResolvedValueOnce(cancel(1));
      await sync();
      m.requestPage.mockResolvedValueOnce(cancel(1));
      await sync();
      const flags = await flagsOf();
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({
        kind: "cancelled_in_source",
        documentId: null,
      });
      expect(flags[0].inboxItemId).toBe((await rows())[0].id);
    });

    it("a row already flagged by a person's check gets the cancellation flag too", async () => {
      await seedBill(db(), orgId, {
        contactVatNumber: "123456789",
        supplierInvoiceNumber: "A 0001",
        total: "200.00",
        expenseDate: `${YEAR}-03-10`,
      });
      m.requestPage.mockResolvedValueOnce(page([inv(1)]));
      await sync();
      expect((await flagsOf()).map((f) => f.kind)).toEqual(["amount_mismatch"]);
      m.requestPage.mockResolvedValueOnce(cancel(1));
      await sync();
      expect((await flagsOf()).map((f) => f.kind).sort()).toEqual([
        "amount_mismatch",
        "cancelled_in_source",
      ]);
    });
  });

  describe("a stored row read again", () => {
    const ctxOf = () => ({
      orgId,
      direction: "received" as const,
      startDate: `${YEAR}-01-01`,
      dryRun: false,
      records: records(orgId),
      tried: new Set<string>(),
      counts: emptyCounts(),
    });

    /** Syncs inv(1), then unlinks its row and hands the expense to the user. */
    async function unlinkedRowWithManualExpense(spec: InvoiceSpec = {}) {
      m.requestPage.mockResolvedValueOnce(page([inv(1, spec)]));
      await sync();
      const [exp] = await expenseRows();
      await db()
        .update(documents)
        .set({
          origin: "manual",
          integration: null,
          importIdempotencyKey: null,
        })
        .where(eq(documents.id, exp.id));
      await db()
        .update(inboxItems)
        .set({ documentId: null, status: 1, amount: "1.00" })
        .where(eq(inboxItems.orgId, orgId));
      return exp;
    }

    it("counts the new settle outcome like a fresh record, not as skipped", async () => {
      const exp = await unlinkedRowWithManualExpense();
      const ctx = ctxOf();
      await dispatchInvoice(ctx, inv(1));
      expect(ctx.counts.linked).toBe(1);
      expect(ctx.counts.skipped).toBe(0);
      const [row] = await rows();
      expect(row.documentId).toBe(exp.id);
    });

    it("applies a cancellation to the target the new settle linked", async () => {
      const exp = await unlinkedRowWithManualExpense();
      await dispatchInvoice(ctxOf(), inv(1, { cancelledByMark: mark(99) }));
      const flags = await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.documentId, exp.id));
      expect(flags.length).toBeGreaterThan(0);
    });

    it("settles with the dispatcher's options: a record of the direction's type is built", async () => {
      await unlinkedRowWithManualExpense();
      await db().delete(documents).where(eq(documents.orgId, orgId));
      const ctx = ctxOf();
      await dispatchInvoice(ctx, inv(1));
      expect(ctx.counts.created).toBe(1);
      expect(await expenseRows()).toHaveLength(1);
    });

    it("settles with the dispatcher's options: a self-recorded type is never drafted", async () => {
      m.requestPage.mockResolvedValueOnce(page([inv(1, { type: "13.1" })]));
      await sync();
      await db()
        .update(inboxItems)
        .set({ amount: "1.00" })
        .where(eq(inboxItems.orgId, orgId));
      await dispatchInvoice(ctxOf(), inv(1, { type: "13.1" }));
      expect(await expenseRows()).toHaveLength(0);
      const [row] = await rows();
      expect(row.documentId).toBeNull();
    });
  });

  it("AC-9: an invalid record is counted, never blocks the others, holds the baseline until it gives up after five tries", async () => {
    const allow = await refuseStoring(db(), mark(1));
    const bad = inv(1);
    for (let i = 1; i <= 4; i++) {
      m.requestPage.mockResolvedValueOnce(page([bad, inv(2)]));
      await sync();
      const c = await counts();
      expect(c.failed).toContainEqual({
        mark: mark(1),
        code: "record_failed",
      });
      expect((await cursor())?.baselineMark).toBe("0");
    }
    expect(await expenseRows()).toHaveLength(1);
    // The fifth failed try is the last: the baseline moves on.
    m.requestPage.mockResolvedValueOnce(page([bad, inv(2)]));
    await sync();
    expect((await cursor())?.baselineMark).toBe(mark(2));
    m.requestPage.mockResolvedValueOnce(page([bad]));
    await sync();
    expect((await counts()).failed).toContainEqual({
      mark: mark(1),
      code: "gave_up",
    });
    // Sync now gives it fresh attempts.
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync("manual");
    expect((await cursor())?.attempts).toEqual({});
    await allow();
  });

  it("AC-9: a record refused by its content is kept as damaged and does not hold the baseline", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { gross: "12345678901234.00" }), inv(2)]),
    );
    await sync();
    expect((await counts()).failed).toContainEqual({
      mark: mark(1),
      code: "invalid_record",
    });
    expect((await cursor())?.baselineMark).toBe(mark(2));
    expect((await cursor())?.replayFrom).toBe(mark(1));
    expect(await rows()).toHaveLength(2);
  });

  it("AC-9: a record whose lines do not match its totals fails with totals_mismatch, stays unmatched, and gives up after five runs", async () => {
    m.requestPage.mockResolvedValueOnce(page([inv(1, { net: "90.00" })]));
    await sync();
    const [r] = await rows();
    expect(r.status).toBe(1);
    expect((await counts()).failed[0].code).toBe("totals_mismatch");
    for (let i = 0; i < 6; i++) {
      m.requestPage.mockResolvedValueOnce(page([]));
      await sync();
    }
    expect(await expenseRows()).toHaveLength(0);
    expect((await cursor())?.attempts[mark(1)]).toBe(5);
  });

  it("AC-9: rejected parser records are counted with MARK and path; one without a MARK holds the baseline", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1)], {
        rejected: [
          {
            list: "invoices",
            index: 1,
            mark: mark(9),
            paths: ["/a/b"],
            reasons: ["decimals"],
          },
          { list: "invoices", index: 2, mark: null, paths: [], reasons: [] },
        ],
      }),
    );
    const r = await sync();
    expect(r.status).toBe("partial");
    const c = await counts();
    expect(c.rejectedTotal).toBe(2);
    expect(c.rejected[0]).toEqual({
      mark: mark(9),
      path: "/a/b",
      reason: "decimals",
    });
    expect((await cursor())?.baselineMark).toBe("0");
    expect(await expenseRows()).toHaveLength(1);
  });

  it("AC-4: documents issued before the start date are counted, not stored, and do not hold the baseline back", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { date: `${YEAR - 1}-12-31` }), inv(2)]),
    );
    await sync();
    expect(await rows()).toHaveLength(1);
    expect((await counts()).beforeStart).toBe(1);
    expect((await cursor())?.baselineMark).toBe(mark(2));
  });

  it("AC-5: marks above 2^53 round-trip as strings", async () => {
    const big = "9007199254740995";
    m.requestPage.mockResolvedValueOnce(page([invoice(big)]));
    await sync();
    expect((await cursor())?.baselineMark).toBe(big);
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    expect(m.requestPage.mock.calls.at(-1)![2].mark).toBe(big);
  });

  it("AC-5: the page cap leaves the token and reports more", async () => {
    m.requestPage
      .mockResolvedValueOnce(page([inv(1)], { continuation: token(1) }))
      .mockResolvedValueOnce(page([inv(2)], { continuation: token(2) }))
      .mockResolvedValueOnce(page([inv(3)], { continuation: token(3) }));
    const r = await sync();
    expect(r).toEqual({ status: "completed", more: true });
    const c = await cursor();
    expect(c?.continuation?.nextPartitionKey).toBe("pk3");
    expect(c?.baselineMark).toBe("0");
    expect(m.requestPage).toHaveBeenCalledTimes(3);
  });

  it("AC-5: a saved token older than a day is not sent", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1)], { continuation: token(1) }),
    );
    m.requestPage.mockRejectedValueOnce(new MydataInboundError("timeout"));
    await expect(sync()).rejects.toThrow();
    const c = (await cursor())!;
    await saveCursor(
      db(),
      orgId,
      R,
      {
        ...c,
        rev: c.rev + 1,
        continuation: {
          ...c.continuation!,
          savedAt: new Date(Date.now() - 25 * 3600_000).toISOString(),
        },
      },
      c.rev,
    );
    m.requestPage.mockResolvedValueOnce(page([inv(2)]));
    await sync();
    const call = m.requestPage.mock.calls.at(-1)!;
    expect(call[2].continuation).toBeUndefined();
    expect(call[2].mark).toBe("0");
  });

  it("AC-5: a token the API refuses restarts the chain once from the same baseline; a second refusal fails the run", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1)], { continuation: token(1) }),
    );
    m.requestPage.mockRejectedValueOnce(new MydataInboundError("timeout"));
    await expect(sync()).rejects.toThrow();
    m.requestPage
      .mockRejectedValueOnce(new MydataInboundError("bad_request"))
      .mockResolvedValueOnce(page([inv(1), inv(2)]));
    await sync();
    expect(m.requestPage.mock.calls.at(-1)![2].continuation).toBeUndefined();
    expect((await cursor())?.baselineMark).toBe(mark(2));
    expect(await expenseRows()).toHaveLength(2);

    m.requestPage
      .mockResolvedValueOnce(page([inv(3)], { continuation: token(3) }))
      .mockRejectedValueOnce(new MydataInboundError("timeout"));
    await expect(sync()).rejects.toThrow();
    m.requestPage
      .mockRejectedValueOnce(new MydataInboundError("aade_error"))
      .mockRejectedValueOnce(new MydataInboundError("aade_error"));
    await expect(sync()).rejects.toMatchObject({ code: "aade_error" });
  });

  it("a repeated continuation token fails with pagination_loop", async () => {
    m.requestPage
      .mockResolvedValueOnce(page([inv(1)], { continuation: token(1) }))
      .mockResolvedValueOnce(page([inv(2)], { continuation: token(1) }));
    await expect(sync()).rejects.toMatchObject({ code: "pagination_loop" });
  });

  it("AC-10: removed credentials stop the run before the next page and write no more", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1)], { continuation: token(1) }),
    );
    m.loadMydataConfig
      .mockResolvedValueOnce(production) // direction setup
      .mockResolvedValueOnce(production) // page 1
      .mockRejectedValueOnce(new MydataInboundError("no_credentials"));
    const r = await sync();
    expect(r.status).toBe("credentials_removed");
    expect(m.requestPage).toHaveBeenCalledTimes(1);
    expect((await cursor())?.continuation?.nextPartitionKey).toBe("pk1");
  });

  it("AC-10: a run whose revision is stale stops without writing the cursor", async () => {
    m.requestPage.mockImplementationOnce(async () => {
      // Another run moves the cursor while this page is in flight.
      const c = emptyCursor(
        `${YEAR}-01-01`,
        "production",
        accountKeyFor("user1", "production"),
        5,
      );
      await db()
        .update(connectorSyncStates)
        .set({ cursorJson: { ...c, baselineMark: mark(99) } })
        .where(eq(connectorSyncStates.orgId, orgId));
      return page([inv(1)]);
    });
    const r = await sync();
    expect(r.status).toBe("superseded");
    expect((await cursor())?.baselineMark).toBe(mark(99));
    expect((await cursor())?.rev).toBe(5);
  });

  it("an auth error blocks scheduled runs for a day, never a manual run", async () => {
    m.requestPage.mockRejectedValueOnce(new MydataInboundError("auth"));
    await expect(sync()).rejects.toMatchObject({ code: "auth" });
    expect((await readSyncState(db(), orgId, R))?.lastError).toBe("auth");
    m.requestPage.mockClear();
    expect(await sync("schedule")).toEqual({
      status: "auth_blocked",
      more: false,
    });
    expect(await sync("continue")).toMatchObject({ status: "auth_blocked" });
    expect(m.requestPage).not.toHaveBeenCalled();
    m.requestPage.mockResolvedValueOnce(page([inv(1)]));
    expect((await sync("manual")).status).toBe("completed");
    // One success clears the error.
    expect((await readSyncState(db(), orgId, R))?.lastError).toBeNull();
  });

  it("AC-11: a cursor saved for the sandbox is reset for production, and for another user id", async () => {
    await db()
      .insert(connectorSyncStates)
      .values({
        orgId,
        connector: R,
        cursorJson: {
          ...emptyCursor(
            `${YEAR}-01-01`,
            "sandbox",
            accountKeyFor("user1", "sandbox"),
            3,
          ),
          baselineMark: mark(500),
        },
      });
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    expect(m.requestPage.mock.calls[0][2].mark).toBe("0");
    expect((await cursor())?.environment).toBe("production");
    m.loadMydataConfig.mockResolvedValue({
      ...production,
      aadeUserId: "user2",
    });
    m.requestPage.mockResolvedValueOnce(page([inv(1)]));
    await sync();
    expect((await cursor())?.accountKey).toBe(
      accountKeyFor("user2", "production"),
    );
  });

  it("AC-11: a sandbox run writes nothing but its state, unless MYDATA_SANDBOX_WRITE is set", async () => {
    m.loadMydataConfig.mockResolvedValue({
      ...production,
      environment: "sandbox",
    });
    m.requestPage.mockResolvedValueOnce(
      page([inv(1), inv(2, { type: "17.1" }), inv(3, { type: "5.1" })]),
    );
    await sync();
    expect(await rows()).toHaveLength(0);
    expect(await expenseRows()).toHaveLength(0);
    const c = await counts();
    expect(c.wouldCreate).toBe(2);
    expect(c.ignored.type_not_used).toBe(1);
    expect((await cursor())?.environment).toBe("sandbox");

    process.env.MYDATA_SANDBOX_WRITE = "true";
    m.requestPage.mockResolvedValueOnce(page([inv(4)]));
    await sync();
    expect(await rows()).toHaveLength(1);
    expect(await expenseRows()).toHaveLength(1);
  });

  it("AC-13 prerequisite: a repair for one org never touches another org's rows", async () => {
    const other = await seedOrg(db(), `sync-other-${slugCounter}`);
    m.fx.mockRejectedValueOnce(new Error("down"));
    m.requestPage.mockResolvedValueOnce(page([foreign(1)]));
    await sync();
    const otherRowsBefore = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, other));
    expect(otherRowsBefore).toHaveLength(0);
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
    expect(await purchasesOf(db(), other)).toHaveLength(0);
  });
});

describe("setStartDate", () => {
  beforeEach(async () => {
    orgId = await seedOrg(db(), `start-${++slugCounter}`);
    m.requestPage.mockReset();
    m.transmitted.mockReset();
    m.transmitted.mockResolvedValue(page([]));
    m.loadMydataConfig.mockReset();
    m.loadMydataConfig.mockResolvedValue(production);
    m.fx.mockResolvedValue({ rate: 1 });
  });

  it("rejects dates in the future, before 2021 and malformed", async () => {
    for (const bad of ["2020-12-31", "2999-01-01", "nope", "2026-02-30"]) {
      expect(await setStartDate(db(), orgId, bad, TODAY)).toEqual({
        ok: false,
        reason: "invalid_start_date",
      });
    }
  });

  it("moving it earlier rescans from zero and bumps the revision; moving it later keeps the baseline", async () => {
    m.requestPage.mockResolvedValueOnce(page([inv(1)]));
    await sync();
    const before = (await cursor())!;
    expect(before.baselineMark).toBe(mark(1));
    expect(await setStartDate(db(), orgId, "2024-01-01", TODAY)).toEqual({
      ok: true,
    });
    const earlier = (await cursor())!;
    expect(earlier.startDate).toBe("2024-01-01");
    expect(earlier.baselineMark).toBe("0");
    expect(earlier.rev).toBeGreaterThan(before.rev);

    m.requestPage.mockResolvedValueOnce(page([inv(2)]));
    await sync();
    const mid = (await cursor())!;
    await setStartDate(db(), orgId, `${YEAR}-02-01`, TODAY);
    const later = (await cursor())!;
    expect(later.startDate).toBe(`${YEAR}-02-01`);
    expect(later.baselineMark).toBe(mid.baselineMark);
    expect(later.rev).toBeGreaterThan(mid.rev);
  });

  it("without a readable login it answers no_credentials", async () => {
    m.loadMydataConfig.mockRejectedValueOnce(
      new MydataInboundError("no_credentials"),
    );
    expect(await setStartDate(db(), orgId, "2024-01-01", TODAY)).toEqual({
      ok: false,
      reason: "no_credentials",
    });
  });
});

describe("a run that meets a busy turn", () => {
  const DOUBLED = [{ net: "200.00", vat: "48.00", cat: "1" }];

  beforeEach(async () => {
    orgId = await seedOrg(db(), `mydata-busy-${++slugCounter}`);
    m.turn.free = 0;
    m.turn.busy = 0;
    m.fx.mockReset().mockResolvedValue({ rate: 1.1 });
    m.requestPage.mockReset();
    m.transmitted.mockReset().mockResolvedValue(page([]));
    m.loadMydataConfig.mockResolvedValue(production);
  });

  it("does not move past a correction it could not store, and counts no failure", async () => {
    const nameless = { issuerVat: null };
    m.requestPage.mockResolvedValueOnce(page([inv(1, nameless)]));
    await sync();
    const corrected = () =>
      page([inv(1, { ...nameless, lines: DOUBLED }), inv(2)]);
    m.requestPage.mockResolvedValueOnce(corrected());
    m.turn.busy = 1;
    await sync();

    expect((await counts()).failed).toEqual([]);
    expect((await cursor())?.baselineMark).toBe(mark(1));
    expect((await cursor())?.attempts).toEqual({});
    const first = (await rows()).find((r) => r.externalRef === mark(1));
    expect(first?.buildFailure).toBe("supplier_required");

    m.requestPage.mockResolvedValueOnce(corrected());
    await sync();
    const stored = (await rows()).find((r) => r.externalRef === mark(1));
    expect(stored?.amount).toBe("248.00");
  });

  it("counts a purchase that waits for its supplier as left for you, not failed", async () => {
    m.requestPage.mockResolvedValueOnce(page([inv(1, { issuerVat: null })]));
    await sync();

    expect(await counts()).toMatchObject({ failed: [], unmatched: 1 });
  });

  it("books a supplier named alone, all else as before", async () => {
    m.requestPage.mockResolvedValueOnce(page([inv(1, { issuerVat: null })]));
    await sync();
    expect((await rows())[0]!.buildFailure).toBe("supplier_required");

    m.requestPage.mockResolvedValueOnce(page([inv(1)]));
    await sync();

    expect(await expenseRows()).toHaveLength(1);
    expect((await rows())[0]!.buildFailure).toBeNull();
  });

  it("books a corrected record that was stuck on its supplier, after a busy turn", async () => {
    m.requestPage.mockResolvedValueOnce(page([inv(1, { issuerVat: null })]));
    await sync();
    expect((await rows())[0]!.buildFailure).toBe("supplier_required");

    m.requestPage.mockResolvedValueOnce(page([inv(1, { lines: DOUBLED })]));
    // Its booking is busy, so nothing of it is stored and it is read again.
    m.turn.free = 1;
    m.turn.busy = 1;
    await sync();
    expect(await expenseRows()).toHaveLength(0);

    m.requestPage.mockResolvedValueOnce(page([inv(1, { lines: DOUBLED })]));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
  });

  it("settles a cancelled record of a type never drafted as a live run does", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { type: "3.1", cancelledByMark: mark(70) })]),
    );
    // The row is stored; the settle is busy, so the next run's repair does it.
    m.turn.free = 1;
    m.turn.busy = 1;
    await sync();
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();

    const [row] = await rows();
    expect(row!.status).toBe(1);
    const cards = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(cards.map((c) => c.kind)).toEqual(["cancelled_in_source"]);
  });
});
