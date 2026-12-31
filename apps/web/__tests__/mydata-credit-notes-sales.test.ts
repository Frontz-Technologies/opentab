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
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  countryIntegrationSubmissions,
  documentFlags,
  documentLineTaxes,
  documentLinks,
  documentLines,
  documents,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  organisations,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// Synced sales credit notes (5.1, 5.2, 11.4) become read-only credit notes in
// `document` that lower revenue and VAT in their own month; the tax call is
// stubbed.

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
const { MYDATA_CONNECTOR } = await import(`${base}/sync-state`);
const { getOutputVat, getRevenue } = await import("../lib/reports/queries");
const { documentTaxIdKey } = await import("@/lib/documents");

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
const issued = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { counterpartVat: "987654321", ...spec });
// 1,000.00 gross: 806.45 net and 193.55 VAT.
const THOUSAND: InvoiceSpec["lines"] = [{ net: "806.45", vat: "193.55" }];
const credit = (n: number, spec: InvoiceSpec = {}) =>
  issued(n, { type: "5.1", lines: THOUSAND, ...spec });

const creditRows = () =>
  db()
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.kind, "credit_note")));
const linkRows = () =>
  db().select().from(documentLinks).where(eq(documentLinks.orgId, orgId));
const sourceRows = () =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
// The stored bare number and country read as the text a client sees.
const taxText = (d: {
  counterpartyTaxId: string | null;
  counterpartyCountry: string | null;
}) => documentTaxIdKey(d.counterpartyTaxId ?? "", d.counterpartyCountry, "GR");
const counts = async () => {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, MYDATA_CONNECTOR.transmitted),
      ),
    );
  return row?.c as { failed: { mark: string; code: string }[] };
};
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const nextIssued = (...docs: ReturnType<typeof invoice>[]) =>
  m.transmitted.mockResolvedValueOnce(page(docs));
const month = (n: number) => ({
  start: new Date(Date.UTC(year, n - 1, 1)),
  end: new Date(Date.UTC(year, n, 0)),
});
const revenue = async (n: number) =>
  (await getRevenue(orgId, month(n).start, month(n).end, db())).total;
const vat = async (n: number) =>
  (await getOutputVat(orgId, month(n).start, month(n).end, db())).reduce(
    (sum, r) => sum + r.vatAmount,
    0,
  );

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `credit-sync-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
});

describe("the tax ID text on a sales credit note", () => {
  it("has the country's prefix abroad and none in Greece", async () => {
    nextIssued(
      credit(21, {
        counterpartName: "Berlin GmbH",
        counterpartVat: "811111111",
        counterpartCountry: "DE",
      }),
      credit(22, { counterpartName: "Athens SA" }),
    );
    await sync();
    const byName = Object.fromEntries(
      (await creditRows()).map((c) => [c.counterpartyName, taxText(c)]),
    );
    expect(byName).toMatchObject({
      "Berlin GmbH": "DE811111111",
      "Athens SA": "987654321",
    });
  });
});

describe("AC-1: a sales credit note lowers revenue and VAT in its own month", () => {
  it("an invoice and a credit of 1,000 in the same month net to exactly 0", async () => {
    nextIssued(issued(1, { lines: THOUSAND }), credit(2));
    await sync();
    expect(await creditRows()).toHaveLength(1);
    expect(await revenue(3)).toBe(0);
    expect(await vat(3)).toBe(0);
  });

  it("in different months each stays in its own month", async () => {
    nextIssued(
      issued(1, { lines: THOUSAND }),
      credit(2, { date: `${year}-04-10` }),
    );
    await sync();
    expect(await revenue(3)).toBeCloseTo(806.45, 2);
    expect(await revenue(4)).toBeCloseTo(-806.45, 2);
    expect(await vat(3)).toBeCloseTo(193.55, 2);
    expect(await vat(4)).toBeCloseTo(-193.55, 2);
  });

  it("keeps the document's own cents: net, VAT and total add up exactly", async () => {
    nextIssued(
      credit(3, {
        lines: [
          { net: "33.33", vat: "8.00" },
          { net: "0.01", vat: "0.00", cat: "7" },
        ],
      }),
    );
    await sync();
    const [cn] = await creditRows();
    expect(cn).toMatchObject({
      lineNetTotal: "33.34",
      vatTotal: "8.00",
      taxInclusiveTotal: "41.34",
      status: "issued",
      issuer: "external",
      currencyCode: "EUR",
    });
    const lines = await db()
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, cn.id));
    const taxes = await db()
      .select()
      .from(documentLineTaxes)
      .where(eq(documentLineTaxes.documentId, cn.id));
    const sum =
      lines.reduce((s, l) => s + Math.round(Number(l.netAmount) * 100), 0) +
      taxes.reduce((s, t) => s + Math.round(Number(t.amount) * 100), 0);
    expect(sum).toBe(4134);
    expect(await linkRows()).toHaveLength(0);
  });

  it("links the stored invoice it is correlated with", async () => {
    nextIssued(issued(1, { lines: THOUSAND }));
    await sync();
    nextIssued(credit(2, { correlated: [mark(1)] }));
    await sync();
    const [invoiceRow] = (await sourceRows()).filter(
      (r) => r.externalRef === mark(1),
    );
    const [cn] = await creditRows();
    const [link] = await linkRows();
    expect(link).toMatchObject({
      fromDocumentId: cn.id,
      toDocumentId: invoiceRow.documentId,
      type: "credits",
    });
  });

  it("builds only 5.1, 5.2 and 11.4 as credit notes: 8.5 stays for the user, 13.31 and 14.31 are the buyer's", async () => {
    nextIssued(
      credit(1, { type: "5.2" }),
      credit(2, { type: "11.4" }),
      credit(3, { type: "8.5" }),
      credit(4, { type: "13.31" }),
      credit(5, { type: "14.31" }),
    );
    await sync();
    expect(await creditRows()).toHaveLength(2);
    const parked = (await sourceRows()).filter(
      (r) => r.status === INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
    // 14.31 carries VAT here, which a reverse-charge credit must not: flagged.
    expect(parked.map((r) => r.externalRef).sort()).toEqual([mark(3), mark(5)]);
  });
});

describe("AC-2: the same credit note counts once", () => {
  it("seen again in a later run, it is not made twice", async () => {
    nextIssued(credit(1));
    await sync();
    nextIssued(credit(1));
    await sync();
    expect(await creditRows()).toHaveLength(1);
  });

  /** A credit note of the org typed in or imported: number "A 0001", 1,000.00 with 193.55 VAT. */
  async function seedTyped(
    values: Omit<Partial<typeof documents.$inferInsert>, "kind"> = {},
  ): Promise<string> {
    return seedSaleDocument(db(), orgId, {
      kind: "credit_note",
      number: "A 0001",
      issueDate: `${year}-03-10`,
      counterpartyName: "Own client",
      counterpartyTaxId: "987654321",
      lineNetTotal: "806.45",
      taxExclusiveTotal: "806.45",
      vatTotal: "193.55",
      taxInclusiveTotal: "1000.00",
      payableTotal: "1000.00",
      ...values,
    });
  }

  it("one typed in or imported by CSV is linked, and no second one is made", async () => {
    const typed = await seedTyped();
    nextIssued(credit(1));
    await sync();
    const all = await creditRows();
    expect(all).toHaveLength(1);
    expect(all[0].issuer).toBe("opentab");
    const [source] = await sourceRows();
    expect(source).toMatchObject({
      documentId: typed,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
    });
  });

  it("the same number with another total is left for the user, and nothing is made", async () => {
    await seedTyped({
      lineNetTotal: "805.45",
      taxExclusiveTotal: "805.45",
      taxInclusiveTotal: "999.00",
      payableTotal: "999.00",
    });
    nextIssued(credit(1));
    await sync();
    expect(await creditRows()).toHaveLength(1);
    const [source] = await sourceRows();
    expect(source.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(source.documentId).toBeNull();
    expect((await flagRows()).map((f) => f.kind)).toEqual(["number_conflict"]);
    expect((await counts()).failed).toEqual([]);
  });

  it("a cancelled note of the same number is not linked, and nothing is made", async () => {
    await seedTyped({ status: "void" });
    nextIssued(credit(1));
    await sync();
    expect(await creditRows()).toHaveLength(1);
    expect((await flagRows()).map((f) => f.kind)).toEqual(["number_conflict"]);
  });

  it("a retail credit note (11.4, no tax ID) finds the typed note when only the separators differ", async () => {
    const typed = await seedTyped({
      number: "A-0001",
      counterpartyTaxId: null,
    });
    nextIssued(credit(1, { type: "11.4", counterpartVat: null, aa: "0001" }));
    await sync();
    const all = await creditRows();
    expect(all).toHaveLength(1);
    const [source] = await sourceRows();
    expect(source.documentId).toBe(typed);
    expect(await flagRows()).toHaveLength(0);
  });

  it("a typed-in note without a number, same client, total and week, is left for the user", async () => {
    await seedTyped({ number: null, status: "draft" });
    nextIssued(credit(1));
    await sync();
    expect(await creditRows()).toHaveLength(1);
    expect((await sourceRows())[0].status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
    expect((await flagRows()).map((f) => f.kind)).toEqual([
      "possible_duplicate",
    ]);
  });

  it("another organisation's credit note is never matched", async () => {
    const [other] = await db()
      .insert(organisations)
      .values(
        testOrg({
          name: "Other",
          slug: `credit-other-${slug}`,
          countryCode: "GR",
        }),
      )
      .returning();
    await seedSaleDocument(db(), other.id, {
      kind: "credit_note",
      number: "A 0001",
      issueDate: `${year}-03-10`,
      counterpartyName: "Theirs",
      counterpartyTaxId: "987654321",
      lineNetTotal: "975.00",
      taxExclusiveTotal: "975.00",
      taxInclusiveTotal: "999.00",
      payableTotal: "999.00",
    });
    nextIssued(credit(1));
    await sync();
    expect(await creditRows()).toHaveLength(1);
    expect(await flagRows()).toHaveLength(0);
  });

  it("without a submission of its own, the same note is built", async () => {
    await seedTyped({ number: "CN-1" });
    nextIssued(credit(1));
    await sync();
    expect(await creditRows()).toHaveLength(2);
  });

  it("a credit note OpenTab submitted itself is ignored, not built again", async () => {
    const own = await seedTyped({ number: "CN-1" });
    await db()
      .insert(countryIntegrationSubmissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        documentId: own,
        externalId: mark(1),
        status: 2, // submission status: submitted
      });
    nextIssued(credit(1));
    await sync();
    expect(await creditRows()).toHaveLength(1);
    expect((await sourceRows())[0]).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "issued_here",
    });
  });
});

describe("cancellation at the tax authority", () => {
  const cancelEvent = (n: number) => ({
    invoiceMark: mark(n),
    cancellationMark: mark(n + 500),
    cancellationDate: `${year}-04-01`,
  });

  it("a note cancelled on arrival is not built, and its reissue under the same number counts once", async () => {
    nextIssued(credit(1, { cancelledByMark: mark(501) }));
    await sync();
    expect(await creditRows()).toHaveLength(0);
    expect((await sourceRows())[0]).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "cancelled_in_source",
    });
    nextIssued(credit(2, { aa: "0001" }));
    await sync();
    const all = await creditRows();
    expect(all).toHaveLength(1);
    expect(all[0].number).toBe("A 0001");
    nextIssued(issued(3, { lines: THOUSAND }));
    await sync();
    expect(await revenue(3)).toBe(0);
  });

  it("a cancelled note and its reissue under the same number: the reissue is built and counts once", async () => {
    nextIssued(issued(1, { lines: THOUSAND }), credit(2, { aa: "0002" }));
    await sync();
    expect(await revenue(3)).toBe(0);
    m.transmitted.mockResolvedValueOnce(
      page([credit(3, { aa: "0002" })], {
        cancelledInvoices: [cancelEvent(2)],
      }),
    );
    await sync();
    const all = await creditRows();
    expect(all.map((c) => c.status).sort()).toEqual(["void", "issued"].sort());
    expect(await flagRows()).toHaveLength(0);
    expect((await counts()).failed).toEqual([]);
    expect(await revenue(3)).toBe(0);
  });

  it("each cancellation frees the number again, so the third note under it is built", async () => {
    nextIssued(credit(1, { aa: "0002" }));
    await sync();
    m.transmitted.mockResolvedValueOnce(
      page([credit(2, { aa: "0002" })], {
        cancelledInvoices: [cancelEvent(1)],
      }),
    );
    await sync();
    m.transmitted.mockResolvedValueOnce(
      page([credit(3, { aa: "0002" })], {
        cancelledInvoices: [cancelEvent(2)],
      }),
    );
    await sync();
    const all = await creditRows();
    expect(all).toHaveLength(3);
    expect(all.filter((c) => c.status === "issued")).toHaveLength(1);
    expect(all.map((c) => c.number)).toEqual(["A 0002", "A 0002", "A 0002"]);
    expect(await flagRows()).toHaveLength(0);
    expect((await counts()).failed).toEqual([]);
  });

  it("a cancellation arriving later sets the external note to CANCELLED and out of revenue", async () => {
    nextIssued(issued(1, { lines: THOUSAND }), credit(2));
    await sync();
    expect(await revenue(3)).toBe(0);
    m.transmitted.mockResolvedValueOnce(
      page([], { cancelledInvoices: [cancelEvent(2)] }),
    );
    await sync();
    const [cn] = await creditRows();
    expect(cn.status).toBe("void");
    expect(await revenue(3)).toBeCloseTo(806.45, 2);
    expect(await vat(3)).toBeCloseTo(193.55, 2);
  });
});

describe("AC-8: a credit note that cannot be built stays for the user", () => {
  it("totals that do not add up", async () => {
    nextIssued(credit(1, { net: "700.00" }));
    await sync();
    expect(await creditRows()).toHaveLength(0);
    expect((await counts()).failed).toEqual([
      { mark: mark(1), code: "totals_mismatch" },
    ]);
    expect((await sourceRows())[0].status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
  });

  it("a credit note in another currency", async () => {
    nextIssued(credit(1, { currency: "USD" }));
    await sync();
    expect(await creditRows()).toHaveLength(0);
    expect((await counts()).failed).toEqual([
      { mark: mark(1), code: "currency_not_eur" },
    ]);
    expect((await sourceRows())[0].status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
  });
});

describe("nothing is sent to the tax authority", () => {
  it("a run that builds credit notes only reads, and submits nothing", async () => {
    nextIssued(credit(1), credit(2, { type: "11.4" }));
    await sync();
    expect(await creditRows()).toHaveLength(2);
    expect(m.transmitted.mock.calls.map((c) => c[1])).toEqual([
      "RequestTransmittedDocs",
    ]);
    expect(m.received.mock.calls.map((c) => c[1])).toEqual(["RequestDocs"]);
    expect(
      await db()
        .select()
        .from(countryIntegrationSubmissions)
        .where(eq(countryIntegrationSubmissions.orgId, orgId)),
    ).toHaveLength(0);
  });
});
