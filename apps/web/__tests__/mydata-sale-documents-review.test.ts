import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  countryIntegrationSubmissions,
  creditNotes,
  documentFlags,
  documentLinks,
  documents,
  inboundDocuments,
  invoices,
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
vi.mock("@/lib/documents/read-kinds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: ["invoice", "credit_note"],
}));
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

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice, settleOptionsFor } = await import(
  `${base}/record-dispatch`
);
const { completeUnfinished } = await import(`${base}/repair`);
const { emptyCounts } = await import(`${base}/counts`);
const { emptyCursor } = await import(`${base}/cursor`);
const { isExhausted } = await import(`${base}/cursor-advance`);
const { allocateNumber } = await import("../lib/books/numbering");

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const ctx = () => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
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
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const oldRows = async () =>
  (await db().select().from(invoices).where(eq(invoices.orgId, orgId))).length +
  (await db().select().from(creditNotes).where(eq(creditNotes.orgId, orgId)))
    .length;
const credits = () =>
  db()
    .select()
    .from(documentLinks)
    .where(
      and(eq(documentLinks.orgId, orgId), eq(documentLinks.type, "credits")),
    );
const cursor = () => emptyCursor("2026-01-01", "production", "acct");
const repair = () =>
  completeUnfinished(orgId, cursor(), emptyCounts(), "transmitted");
const submit = (documentId: string, mark: string, status: number) =>
  db().insert(countryIntegrationSubmissions).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    externalId: mark,
    documentId,
    status,
  });
const openOf = async (id: string) =>
  (await db().execute(
    sql`select ${sql.raw("(greatest(payable_total - paid_total - coalesce((select sum(cl.amount) from document_link cl where cl.to_document_id = d.id and cl.type = 'credits'), 0), 0))")}::text as o from document d where d.id = ${id}`,
  )) as unknown as { rows?: { o: string }[] } & { o: string }[];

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

describe("B1 repair never writes to the old tables", () => {
  it("a closed period: the next run still refuses and builds no old invoice", async () => {
    await closePeriod(db(), orgId, "2026-01-01", "2026-01-31");
    await expect(
      dispatchInvoice(ctx(), sale(1, { date: "2026-01-10" })),
    ).rejects.toMatchObject({ code: "period_closed" });
    await repair();
    expect(await oldRows()).toBe(0);
    expect(await docs()).toHaveLength(0);
  });

  it("more kept back than owed: no old invoice and no old credit note after repair", async () => {
    const kept = { summary: { totalWithheldAmount: "124.01" } };
    await dispatchInvoice(ctx(), sale(2, kept)).catch(() => undefined);
    await dispatchInvoice(ctx(), sale(3, { ...kept, type: "5.1" })).catch(
      () => undefined,
    );
    await repair();
    expect(await oldRows()).toBe(0);
    expect(await docs()).toHaveLength(0);
  });

  it("a waiting row is never given up", async () => {
    await closePeriod(db(), orgId, "2026-01-01", "2026-01-31");
    const s = sale(4, { date: "2026-01-10" });
    await dispatchInvoice(ctx(), s).catch(() => undefined);
    let next = cursor();
    for (let i = 0; i < 6; i++) {
      next = await completeUnfinished(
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

  it("S5: a credit note read before its invoice is linked when the invoice arrives", async () => {
    await dispatchInvoice(
      ctx(),
      sale(21, { type: "5.1", correlated: [sale(20).mark] }),
    );
    expect(await credits()).toHaveLength(0);
    await dispatchInvoice(ctx(), sale(20));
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
    await seedSaleDocument(db(), orgId, {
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
    ).catch((e: { code?: string }) => expect(e.code).toBe("number_conflict"));
    expect(await docs()).toHaveLength(1);
    expect((await rows())[0].documentId).toBeNull();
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
    expect(flags[0]).toMatchObject({ documentId: own, invoiceId: null });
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
    const options = settleOptionsFor(orgId, paid);
    await options.buildInvoice(row);
    await options.buildInvoice(row);
    expect(await docs()).toHaveLength(1);
    expect(
      await db().select().from(payments).where(eq(payments.orgId, orgId)),
    ).toHaveLength(1);
  });
});
