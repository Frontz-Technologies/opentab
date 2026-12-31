import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documentLineTaxes,
  documents,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  payments,
} from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import {
  FIXTURE_DAY,
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";
import { closePeriod } from "./books/writer-fixtures";

// Received records become bills with their own amounts; tax authority is mocked.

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
const { ingestSourceRecord } = await import("@/lib/documents");

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const year = new Date().getUTCFullYear();
const received = (...docs: ReturnType<typeof invoice>[]) =>
  m.received.mockResolvedValueOnce(page(docs));
const bought = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { aa: String(n), ...spec });
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const billsOf = () =>
  db()
    .select()
    .from(documents)
    .where(eq(documents.orgId, orgId))
    .orderBy(documents.payableTotal);
const rowsOf = () =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const flagsOf = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `${SLUG}-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue({
    aadeUserId: "user1",
    subscriptionKey: "key",
    environment: "production",
  });
});
const SLUG = "purchase-bill";

const taxRows = () =>
  db()
    .select()
    .from(documentLineTaxes)
    .where(eq(documentLineTaxes.orgId, orgId));
const only = async () => {
  const all = await billsOf();
  expect(all).toHaveLength(1);
  return all[0];
};

describe("a received record becomes a bill", () => {
  it("B7: withheld tax lowers what is owed, not the cost", async () => {
    received(
      bought(1, {
        lines: [{ net: "1000.00", vat: "240.00" }],
        gross: "1040.00",
        summary: { totalWithheldAmount: "200.00" },
      }),
    );
    await sync();
    expect(await only()).toMatchObject({
      kind: "bill",
      origin: "integration",
      taxExclusiveTotal: "1000.00",
      vatTotal: "240.00",
      withholdingTotal: "200.00",
      payableTotal: "1040.00",
    });
    expect(await flagsOf()).toEqual([]);
    expect(await db().select().from(expenses)).toHaveLength(0);
  });

  it("B8: a fee is a tax row, owed with the bill", async () => {
    received(
      bought(1, {
        gross: "126.00",
        summary: { totalFeesAmount: "2.00" },
      }),
    );
    await sync();
    expect(await only()).toMatchObject({
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      otherTaxTotal: "2.00",
      payableTotal: "126.00",
    });
    expect((await taxRows()).map((t) => [t.taxType, t.amount]).sort()).toEqual([
      ["fee", "2.00"],
      ["vat", "24.00"],
    ]);
  });

  it("B9: under reverse charge the supplier is owed the price, our VAT is no input VAT", async () => {
    const doc = bought(1, {
      type: "14.1",
      issuerCountry: "DE",
      // The second line repeats the price with the VAT we work out ourselves.
      lines: [
        { net: "500.00", vat: "0.00", cat: "7" },
        { net: "500.00", vat: "120.00", cat: "1" },
      ],
    });
    doc.invoiceDetails[0]!.expensesClassification = [
      {
        classificationType: "E3_102_001",
        classificationCategory: "category2_1",
      },
    ];
    doc.invoiceDetails[1]!.expensesClassification = [
      { classificationType: "VAT_361", classificationCategory: "category2_95" },
    ];
    m.transmitted.mockResolvedValueOnce(page([doc]));
    await sync();
    expect(await only()).toMatchObject({
      kind: "bill",
      taxExclusiveTotal: "500.00",
      vatTotal: "0.00",
      payableTotal: "500.00",
    });
    expect(await flagsOf()).toEqual([]);
  });

  it("B10: a foreign supplier's VAT is part of the price", async () => {
    m.transmitted.mockResolvedValueOnce(
      page([
        bought(1, {
          type: "14.30",
          issuerCountry: "DE",
          lines: [{ net: "100.00", vat: "20.00" }],
        }),
      ]),
    );
    await sync();
    expect(await only()).toMatchObject({
      kind: "bill",
      taxExclusiveTotal: "120.00",
      vatTotal: "0.00",
      payableTotal: "120.00",
    });
  });

  it("B44: deductions are not booked; the difference is flagged and noted", async () => {
    received(
      bought(1, {
        gross: "119.00",
        summary: { totalDeductionsAmount: "5.00" },
      }),
    );
    await sync();
    const bill = await only();
    expect(bill.payableTotal).toBe("124.00");
    expect(bill.internalNotes).toContain("deductions 5.00");
    expect(await flagsOf()).toMatchObject([
      { kind: "amount_mismatch", documentId: bill.id, expenseId: null },
    ]);
  });

  it("B45: part card and part credit leaves it unpaid", async () => {
    received(bought(1, { paymentTypes: ["7", "5"] }));
    await sync();
    expect(await only()).toMatchObject({
      payableTotal: "124.00",
      paidTotal: "0.00",
    });
  });

  it.each([
    ["on credit", ["5"], "0.00", 0],
    ["by card", ["7"], "124.00", 1],
  ])(
    "B19: the same record %s again makes nothing new",
    async (_, paymentTypes, paid, count) => {
      received(bought(1, { paymentTypes }));
      await sync();
      const first = await only();
      expect(first).toMatchObject({ paidTotal: paid });
      received(bought(1, { paymentTypes }));
      await sync();
      expect((await only()).id).toBe(first.id);
      expect((await only()).updatedAt).toEqual(first.updatedAt);
      expect(
        await db().select().from(payments).where(eq(payments.orgId, orgId)),
      ).toHaveLength(count);
    },
  );

  it("B32: a record of a closed period stays in the inbox and says so", async () => {
    await closePeriod(db(), orgId, `${year}-01-01`, `${year}-03-31`);
    received(bought(1));
    await sync();
    expect(await billsOf()).toHaveLength(0);
    expect(await rowsOf()).toMatchObject([
      {
        status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
        buildFailure: "period_closed",
      },
    ]);
  });

  it("B43: a cancelled MARK gives a to-do on the bill and voids nothing", async () => {
    received(bought(1));
    await sync();
    const bill = await only();
    m.received.mockResolvedValueOnce(
      page([], {
        cancelledInvoices: [
          {
            invoiceMark: mark(1),
            cancellationMark: mark(99),
            cancellationDate: `${year}-04-01`,
          },
        ],
      }),
    );
    await sync();
    expect((await only()).status).toBe("booked");
    expect(await flagsOf()).toMatchObject([
      { kind: "cancelled_in_source", documentId: bill.id, expenseId: null },
    ]);
  });

  it("B43: a record cancelled on arrival that matches a bill gives its to-do", async () => {
    await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mailbox",
        counterpartyTaxId: "123456789",
        documentNumber: "A-1",
        issueDate: FIXTURE_DAY,
      }),
    );
    const bill = await only();
    received(bought(1, { cancelledByMark: mark(98) }));
    await sync();
    expect((await only()).status).toBe("booked");
    expect(await flagsOf()).toMatchObject([
      { kind: "cancelled_in_source", documentId: bill.id, expenseId: null },
    ]);
  });
});

describe("the rounding cent of VAT goes on a rate that carries VAT", () => {
  const twoRates = (vat: string, gross: string) =>
    bought(1, {
      lines: [
        { net: "500.00", vat: "0.00", cat: "7" },
        { net: "33.33", vat: "8.00", cat: "1" },
      ],
      vat,
      gross,
    });

  it.each([
    ["8.01", "541.34"],
    ["7.99", "541.32"],
  ])(
    "500.00 at no VAT beside 33.33, stated VAT %s, gross %s",
    async (vat, gross) => {
      received(twoRates(vat, gross));
      await sync();
      expect(await only()).toMatchObject({
        vatTotal: vat,
        payableTotal: gross,
        taxExclusiveTotal: "533.33",
      });
      expect(
        (await taxRows()).map((t) => [t.categoryCode, t.amount]).sort(),
      ).toEqual([
        ["S", vat],
        ["Z", "0.00"],
      ]);
    },
  );

  it("VAT on a category with no known rate is refused with its code", async () => {
    received(bought(1, { lines: [{ net: "100.00", vat: "5.00", cat: "8" }] }));
    await sync();
    expect(await billsOf()).toEqual([]);
    expect((await rowsOf())[0].buildFailure).toBe("vat_without_rate");
  });
});
