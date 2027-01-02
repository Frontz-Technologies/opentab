import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  auditEvents,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  contacts,
  countryIntegrationSubmissions,
  documentFlags,
  documentLinks,
  documents,
  fiscalPeriods,
  inboxItems,
  payments,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { closePeriod } from "./books/writer-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

// The sale kinds are on for real: matching and repair run on the new tables.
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
const { dispatchInvoice, settleOptionsFor } = await import(
  `${base}/record-dispatch`
);
const { records } = await import("./helpers/sync");
const { completeUnfinished } = await import(`${base}/repair`);
const { emptyCounts } = await import(`${base}/counts`);
const { emptyCursor } = await import(`${base}/cursor`);
const { isExhausted } = await import(`${base}/cursor-advance`);
const { allocateNumber } = await import("../lib/books/numbering");
const { writeSourceSale } = await import("@/lib/inbox");
const { linkStoredCredits } = await import(`${base}/credit-links`);
const { linkWaitingCredits } = await import(`${base}/repair`);
const { processPage } = await import(`${base}/page-processor`);

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const ctx = () => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  records: records(orgId),
  tried: new Set<string>(),
  counts: emptyCounts(),
});
const sale = (n: number, spec: InvoiceSpec = {}) =>
  invoice(`400000000${String(n).padStart(6, "0")}`, {
    counterpartVat: "987654321",
    date: "2026-03-10",
    aa: String(n),
    series: "A",
    ...spec,
  });
const docs = () =>
  db().select().from(documents).where(eq(documents.orgId, orgId));
const rows = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const credits = () =>
  db()
    .select()
    .from(documentLinks)
    .where(
      and(eq(documentLinks.orgId, orgId), eq(documentLinks.type, "credits")),
    );
const cursor = () => emptyCursor("2026-01-01", "production", "acct");
const repair = () =>
  completeUnfinished(
    records(orgId),
    orgId,
    cursor(),
    emptyCounts(),
    "transmitted",
  );
const submit = (documentId: string, mark: string, status: number) =>
  db().insert(countryIntegrationSubmissions).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    externalId: mark,
    documentId,
    status,
  });

beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-review-${++slug}`);
});

describe("B1 repair builds nothing the sync refused", () => {
  it("a closed period: the next run still refuses and builds nothing", async () => {
    await closePeriod(db(), orgId, "2026-01-01", "2026-01-31");
    await expect(
      dispatchInvoice(ctx(), sale(1, { date: "2026-01-10" })),
    ).rejects.toMatchObject({ code: "period_closed" });
    await repair();
    expect(await docs()).toHaveLength(0);
    // The client the sale names is undone with the refused document.
    expect(
      await db().select().from(contacts).where(eq(contacts.orgId, orgId)),
    ).toHaveLength(0);
  });

  it("more kept back than owed: nothing is built by the repair", async () => {
    const kept = { summary: { totalWithheldAmount: "124.01" } };
    await dispatchInvoice(ctx(), sale(2, kept)).catch(() => undefined);
    await dispatchInvoice(ctx(), sale(3, { ...kept, type: "5.1" })).catch(
      () => undefined,
    );
    await repair();
    expect(await docs()).toHaveLength(0);
  });

  it("a waiting row is never given up", async () => {
    await closePeriod(db(), orgId, "2026-01-01", "2026-01-31");
    const s = sale(4, { date: "2026-01-10" });
    await dispatchInvoice(ctx(), s).catch(() => undefined);
    let next = cursor();
    for (let i = 0; i < 6; i++) {
      next = await completeUnfinished(
        records(orgId),
        orgId,
        next,
        emptyCounts(),
        "transmitted",
      );
    }
    expect(isExhausted(next, s.mark)).toBe(false);
  });
});

describe("B2 numbers as the sync stores them", () => {
  it.each([
    ["series and aa apart", (n: number) => String(n)],
    [
      "our own format as the aa",
      (n: number) => `INV-${String(n).padStart(4, "0")}`,
    ],
  ])("%s: the next number is INV-0004", async (_name, aa) => {
    for (const n of [1, 2, 3]) {
      await dispatchInvoice(ctx(), sale(n, { series: "INV", aa: aa(n) }));
    }
    const got = await db().transaction((tx) =>
      allocateNumber(tx as never, orgId, "invoice", null, "2026-03-10"),
    );
    expect(got.number).toBe("INV-0004");
  });
});

describe("B3 and S5 to S7 credit links", () => {
  it("B3: a credit over two invoices links each with no amount", async () => {
    await dispatchInvoice(ctx(), sale(10));
    await dispatchInvoice(
      ctx(),
      sale(11, { lines: [{ net: "300.00", vat: "72.00", cat: "1" }] }),
    );
    await dispatchInvoice(
      ctx(),
      sale(12, { type: "5.1", correlated: [sale(10).mark, sale(11).mark] }),
    );
    const links = await credits();
    expect(links).toHaveLength(2);
    expect(links.every((l) => l.amount === null)).toBe(true);
  });

  it("S5: a credit note read before its invoice is linked by the step", async () => {
    await dispatchInvoice(
      ctx(),
      sale(21, { type: "5.1", correlated: [sale(20).mark] }),
    );
    expect(await credits()).toHaveLength(0);
    await dispatchInvoice(ctx(), sale(20));
    await link();
    const links = await credits();
    expect(links).toHaveLength(1);
    expect(links[0].amount).toBe("124.00");
  });

  it("a credit over two invoices of which one is here: no amount on it, also after the second arrives", async () => {
    await dispatchInvoice(ctx(), sale(13));
    await dispatchInvoice(
      ctx(),
      sale(15, { type: "5.1", correlated: [sale(13).mark, sale(14).mark] }),
    );
    expect((await credits()).map((l) => l.amount)).toEqual([null]);
    await dispatchInvoice(ctx(), sale(14));
    await link();
    expect((await credits()).map((l) => l.amount)).toEqual([null, null]);
  });

  it("an own credit note whose send got no answer is linked, never stored twice", async () => {
    const own = await seedSaleDocument(db(), orgId, {
      kind: "credit_note",
      number: "CN-0001",
    });
    const back = { type: "5.1", series: "CN", aa: "CN-0001" };
    await dispatchInvoice(ctx(), sale(16, back));
    expect(await docs()).toHaveLength(1);
    expect((await rows())[0].documentId).toBe(own);
  });

  it("an own credit note with the same number and another total: a person decides, nothing is stored", async () => {
    const own = await seedSaleDocument(db(), orgId, {
      kind: "credit_note",
      number: "CN-0001",
      taxInclusiveTotal: "124.01",
      payableTotal: "124.01",
      vatTotal: "24.01",
    });
    const run = ctx();
    await dispatchInvoice(
      run,
      sale(17, { type: "5.1", series: "CN", aa: "CN-0001" }),
    );
    expect(await docs()).toHaveLength(1);
    expect((await rows())[0].documentId).toBeNull();
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags).toMatchObject([
      { kind: "number_conflict", status: "open", documentId: own },
    ]);
  });

  it("S6: a portal credit note for our own invoice is linked", async () => {
    const own = await seedSaleDocument(db(), orgId);
    await submit(own, sale(30).mark, STATUS.CONFIRMED);
    await dispatchInvoice(ctx(), sale(30));
    await dispatchInvoice(
      ctx(),
      sale(31, { type: "5.1", correlated: [sale(30).mark] }),
    );
    const links = await credits();
    expect(links).toHaveLength(1);
    expect(links[0].toDocumentId).toBe(own);
  });

  it("S7: a full credit of an invoice with withheld tax leaves nothing open", async () => {
    await dispatchInvoice(
      ctx(),
      sale(40, {
        lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
        summary: { totalWithheldAmount: "200.00" },
      }),
    );
    await dispatchInvoice(
      ctx(),
      sale(41, {
        type: "5.1",
        lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
        correlated: [sale(40).mark],
      }),
    );
    const [link] = await credits();
    expect(link.amount).toBe("1040.00");
  });
});

describe("S1 to S4 own sends, cancellation and totals", () => {
  it("S1: a cancelled own send is linked to its sale", async () => {
    const own = await seedSaleDocument(db(), orgId);
    await submit(own, sale(50).mark, STATUS.CANCELLED);
    await dispatchInvoice(ctx(), sale(50));
    expect((await rows())[0].documentId).toBe(own);
    expect(await docs()).toHaveLength(1);
  });

  it("an own send still pending is linked to its own sale, nothing is built", async () => {
    const own = await seedSaleDocument(db(), orgId);
    await submit(own, sale(51).mark, STATUS.PENDING);
    await dispatchInvoice(ctx(), sale(51));
    expect((await rows())[0].documentId).toBe(own);
    expect(await docs()).toHaveLength(1);
  });

  it("S3: an own confirmed sale cancelled in the source is flagged on the document", async () => {
    const own = await seedSaleDocument(db(), orgId);
    await submit(own, sale(52).mark, STATUS.CONFIRMED);
    await dispatchInvoice(
      ctx(),
      sale(52, { cancelledByMark: "400000000999999" }),
    );
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ documentId: own });
  });

  it("S4: the summary decides when the lines are a cent off", async () => {
    await dispatchInvoice(
      ctx(),
      sale(53, {
        lines: [{ net: "99.99", vat: "24.00", cat: "1" }],
        net: "100.00",
        vat: "24.00",
        gross: "124.00",
      }),
    );
    const [d] = await docs();
    expect(d).toMatchObject({
      taxInclusiveTotal: "124.00",
      payableTotal: "124.00",
    });
  });
});

describe("the missing mutation tests", () => {
  it("M3: an own credit note is not built again", async () => {
    const own = await seedSaleDocument(db(), orgId, { kind: "credit_note" });
    await submit(own, sale(60, { type: "5.1" }).mark, STATUS.CONFIRMED);
    await dispatchInvoice(ctx(), sale(60, { type: "5.1" }));
    expect(await docs()).toHaveLength(1);
  });

  it("M4: the same credit note twice: one document, one link", async () => {
    await dispatchInvoice(ctx(), sale(61));
    const credit = sale(62, { type: "5.1", correlated: [sale(61).mark] });
    await dispatchInvoice(ctx(), credit);
    await dispatchInvoice(ctx(), credit);
    expect((await docs()).filter((d) => d.kind === "credit_note")).toHaveLength(
      1,
    );
    expect(await credits()).toHaveLength(1);
  });

  it("M6: a replay of the builder pays nothing twice", async () => {
    const paid = sale(63, { paymentTypes: ["3"] });
    await dispatchInvoice(ctx(), paid);
    const [row] = await rows();
    const options = settleOptionsFor(paid);
    for (let i = 0; i < 2; i += 1) {
      await writeSourceSale(db(), orgId, row, options.readSale(row));
    }
    expect(await docs()).toHaveLength(1);
    expect(
      await db().select().from(payments).where(eq(payments.orgId, orgId)),
    ).toHaveLength(1);
  });
});

const lines = (net: string, vat: string) => [{ net, vat, cat: "1" }];
const amounts = async () => (await credits()).map((l) => l.amount).sort();
const link = () => linkStoredCredits(orgId, records(orgId));
const linkAudit = () =>
  db()
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.orgId, orgId),
        eq(auditEvents.capability, "link_source_credit"),
      ),
    );

describe("F1 the amount of a credit link", () => {
  it("a fee on the invoice: the credit's own amount, the fee stays open", async () => {
    await dispatchInvoice(
      ctx(),
      sale(70, { summary: { totalFeesAmount: "5.00" } }),
    );
    await dispatchInvoice(
      ctx(),
      sale(71, { type: "5.1", correlated: [sale(70).mark] }),
    );
    expect(await amounts()).toEqual(["124.00"]);
  });

  it("the same total credited twice in halves closes an invoice with withheld tax", async () => {
    const held = {
      lines: lines("1000.00", "240.00"),
      summary: { totalWithheldAmount: "200.00" },
    };
    await dispatchInvoice(ctx(), sale(72, held));
    for (const n of [73, 74]) {
      await dispatchInvoice(
        ctx(),
        sale(n, {
          type: "5.1",
          lines: lines("500.00", "120.00"),
          correlated: [sale(72).mark],
        }),
      );
    }
    expect(await amounts()).toEqual(["420.00", "620.00"]);
  });

  it("a credit with withheld tax links its payable total", async () => {
    await dispatchInvoice(ctx(), sale(75));
    await dispatchInvoice(
      ctx(),
      sale(76, {
        type: "5.1",
        summary: { totalWithheldAmount: "20.00" },
        correlated: [sale(75).mark],
      }),
    );
    expect(await amounts()).toEqual(["104.00"]);
  });
});

describe("F2 and F4 one step links stored credit notes", () => {
  const creditOf = (n: number, ...marks: number[]) =>
    sale(n, { type: "5.1", correlated: marks.map((m) => sale(m).mark) });

  it("a credit note before its invoice: linked by the step, a second run adds nothing", async () => {
    await dispatchInvoice(ctx(), creditOf(81, 80));
    await dispatchInvoice(ctx(), sale(80));
    expect(await credits()).toHaveLength(0);
    await link();
    await link();
    expect(await amounts()).toEqual(["124.00"]);
    const [credit] = (await docs()).filter((d) => d.kind === "credit_note");
    // One row for the one link; the second run wrote nothing.
    expect(await linkAudit()).toMatchObject([
      { entity: "credit_note", entityId: credit.id, outcome: "ok" },
    ]);
  });

  it("a credit note before our own invoice", async () => {
    await dispatchInvoice(ctx(), creditOf(83, 82));
    const own = await seedSaleDocument(db(), orgId);
    await submit(own, sale(82).mark, STATUS.CONFIRMED);
    await dispatchInvoice(ctx(), sale(82));
    await link();
    expect((await credits()).map((l) => l.toDocumentId)).toEqual([own]);
  });

  it("our invoice older than the start date, named by our submission", async () => {
    const own = await seedSaleDocument(db(), orgId);
    await submit(own, sale(84).mark, STATUS.CONFIRMED);
    await dispatchInvoice(ctx(), creditOf(85, 84));
    await link();
    expect((await credits()).map((l) => l.toDocumentId)).toEqual([own]);
  });

  it("two invoices named, one missing and then arriving: both links, no amount", async () => {
    await dispatchInvoice(ctx(), sale(86));
    await dispatchInvoice(ctx(), creditOf(88, 86, 87));
    await dispatchInvoice(ctx(), sale(87));
    await link();
    expect(await amounts()).toEqual([null, null]);
  });

  it("a credit note in a closed month, its invoice in an open one: invoice stored, link refused, no error", async () => {
    await dispatchInvoice(
      ctx(),
      sale(90, {
        type: "5.1",
        date: "2026-02-10",
        correlated: [sale(89).mark],
      }),
    );
    await closePeriod(db(), orgId, "2026-02-01", "2026-02-28");
    await dispatchInvoice(ctx(), sale(89, { date: "2026-01-10" }));
    expect((await docs()).filter((d) => d.kind === "invoice")).toHaveLength(1);
    await link();
    await link();
    expect(await credits()).toHaveLength(0);
    expect(await linkAudit()).toEqual([]);
  });

  it("a busy credit step skips the confirmations", async () => {
    await dispatchInvoice(ctx(), creditOf(96, 95));
    await dispatchInvoice(ctx(), sale(95));
    const own = await seedSaleDocument(db(), orgId);
    await submit(own, sale(97).mark, STATUS.STATED);
    await dispatchInvoice(ctx(), sale(97));
    const port = records(orgId);
    const confirmSent = vi.fn(port.confirmSent);
    const busy = vi.fn(async () => ({ kind: "busy" as const }));

    await linkWaitingCredits(orgId, {
      ...port,
      linkCredit: busy,
      confirmSent,
    });
    expect(confirmSent).not.toHaveBeenCalled();

    await linkWaitingCredits(orgId, { ...port, confirmSent });
    expect(confirmSent).toHaveBeenCalled();
  });

  it("one credit that fails does not stop the others, a busy turn does", async () => {
    await dispatchInvoice(ctx(), creditOf(93, 91));
    await dispatchInvoice(ctx(), creditOf(94, 92));
    await dispatchInvoice(ctx(), sale(91));
    await dispatchInvoice(ctx(), sale(92));

    const fails = vi.fn(async () => {
      throw new Error("broken record");
    });
    const port = records(orgId);
    await linkStoredCredits(orgId, { ...port, linkCredit: fails });
    expect(fails).toHaveBeenCalledTimes(2);

    const busy = vi.fn(async () => ({ kind: "busy" as const }));
    expect(await linkStoredCredits(orgId, { ...port, linkCredit: busy })).toBe(
      false,
    );
    expect(busy).toHaveBeenCalledTimes(1);
  });

  it("another organisation with the same MARK is not linked", async () => {
    const other = await seedOrg(db(), `sale-review-other-${++slug}`);
    const foreign = await seedSaleDocument(db(), other);
    await db()
      .insert(countryIntegrationSubmissions)
      .values({
        orgId: other,
        countryCode: "GR",
        kind: "mydata",
        externalId: sale(91).mark,
        documentId: foreign,
        status: STATUS.CONFIRMED,
      });
    await dispatchInvoice(ctx(), creditOf(92, 91));
    await link();
    expect(await credits()).toHaveLength(0);
  });
});

describe("F3 repair leaves closed periods out of its batch", () => {
  it("closed rows before a row that can be stored do not crowd it out", async () => {
    await closePeriod(db(), orgId, "2025-01-01", "2025-12-31");
    for (const n of [100, 101, 102]) {
      await dispatchInvoice(ctx(), sale(n, { date: "2025-03-10" })).catch(
        () => undefined,
      );
    }
    // Waits unbuilt while March 2026 is closed, then the month opens.
    await closePeriod(db(), orgId, "2026-03-01", "2026-03-31");
    await dispatchInvoice(ctx(), sale(103, { date: "2026-03-10" })).catch(
      () => undefined,
    );
    await db()
      .delete(fiscalPeriods)
      .where(
        and(
          eq(fiscalPeriods.orgId, orgId),
          eq(fiscalPeriods.startsOn, "2026-03-01"),
        ),
      );
    await completeUnfinished(
      records(orgId),
      orgId,
      cursor(),
      emptyCounts(),
      "transmitted",
      2,
    );
    expect(await docs()).toHaveLength(1);
  });
});

describe("the last missing tests", () => {
  it("a waiting row on a page is no attempt", async () => {
    await closePeriod(db(), orgId, "2026-01-01", "2026-01-31");
    const s = sale(110, { date: "2026-01-10" });
    const page = {
      invoices: [s],
      cancelledInvoices: [],
      incomeClassifications: [],
      expensesClassifications: [],
      paymentMethods: [],
      rejected: [],
    };
    const c = ctx();
    const { cursor: next } = await processPage(c, page, cursor());
    expect(c.counts).toMatchObject({ failedTotal: 0, unmatched: 1 });
    expect(next.attempts[s.mark] ?? 0).toBe(0);
  });

  it("an own invoice whose send got no answer is linked by its number, never stored twice", async () => {
    const own = await seedSaleDocument(db(), orgId, { number: "INV-0001" });
    await dispatchInvoice(ctx(), sale(111, { series: "INV", aa: "INV-0001" }));
    expect(await docs()).toHaveLength(1);
    expect((await rows())[0].documentId).toBe(own);
  });
});
