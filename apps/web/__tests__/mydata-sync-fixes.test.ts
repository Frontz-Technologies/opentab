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
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  documentFlags,
  inboxItems,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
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
  },
}));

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
const { records: sourceRecords, runMydataSync } =
  await import("./helpers/sync");
const { completeUnfinished } = await import(`${base}/repair`);
const { emptyCounts } = await import(`${base}/counts`);
const { ingestSourceRecord } = await import("./helpers/ingest");
const { toSourceRecord } = await import(`${base}/mapper`);
const { readSyncState, MYDATA_CONNECTOR } = await import(`${base}/sync-state`);
const { accountKeyFor, emptyCursor } = await import(`${base}/cursor`);

const R = MYDATA_CONNECTOR.received;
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

const rows = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const expenseRows = () => purchasesOf(db(), orgId);
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const cursor = async () =>
  (await readSyncState(db(), orgId, R))?.cursor ?? null;
const sync = (trigger: "schedule" | "manual" | "continue" = "schedule") =>
  runMydataSync(orgId, { trigger });

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

beforeEach(async () => {
  orgId = await seedOrg(db(), `fixes-${++slugCounter}`);
  m.requestPage.mockReset();
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
  m.fx.mockReset();
  m.fx.mockResolvedValue({ rate: 1 });
  delete process.env.MYDATA_SANDBOX_WRITE;
});

/** Cursor with a given attempts map, saved as the current one. */
async function seedCursor(patch: Record<string, unknown>) {
  await db()
    .insert(connectorSyncStates)
    .values({
      orgId,
      connector: R,
      cursorJson: {
        ...emptyCursor(
          `${new Date().getUTCFullYear()}-01-01`,
          "production",
          accountKeyFor("user1", "production"),
          1,
        ),
        ...patch,
      },
    });
}

async function onlyExpense() {
  const [exp] = await expenseRows();
  const items = await purchaseLines(db(), exp!.id);
  return { exp: exp!, items };
}

describe("received expense total with fees, stamp duty and withholding", () => {
  const run = async (spec: InvoiceSpec) => {
    m.requestPage.mockResolvedValueOnce(page([inv(1, spec)]));
    await sync();
    return onlyExpense();
  };

  it("adds fees as a tax row so the total is what the supplier charged", async () => {
    const { exp, items } = await run({
      summary: { totalFeesAmount: "3.00", totalGrossValue: "127.00" },
    });
    expect(exp.total).toBe("127.00");
    expect(exp.taxAmount).toBe("24.00");
    expect(exp.subtotal).toBe("100.00");
    expect(items).toMatchObject([
      { netAmount: "100.00", taxAmount: "24.00", others: [["fee", "3.00"]] },
    ]);
  });

  it("adds stamp duty and other taxes", async () => {
    const { exp } = await run({
      summary: {
        totalStampDutyAmount: "1.20",
        totalOtherTaxesAmount: "0.80",
        totalGrossValue: "126.00",
      },
    });
    expect(exp.total).toBe("126.00");
    expect(exp.taxAmount).toBe("24.00");
  });

  it("withholding never lowers the expense", async () => {
    const { exp, items } = await run({
      summary: { totalWithheldAmount: "20.00", totalGrossValue: "104.00" },
    });
    expect(exp.total).toBe("124.00");
    expect(items).toHaveLength(1);
    expect(exp.withholdingTotal).toBe("20.00");
    expect(exp.payableTotal).toBe("104.00");
  });

  it("stores what the document cost (gross + withheld), not what was paid", async () => {
    // net 100 + VAT 24 = 124 owed; 20 is withheld, so 104 is paid.
    await run({
      summary: { totalWithheldAmount: "20.00", totalGrossValue: "104.00" },
    });
    const [row] = await rows();
    expect(row!.amount).toBe("124.00");
    expect(await flagRows()).toEqual([]);
  });

  it("links an existing expense of 124.00 to a document with 20.00 withheld: no second expense, no flag", async () => {
    const existing = await seedBill(db(), orgId, {
      total: "124.00",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
    });
    m.requestPage.mockResolvedValueOnce(
      page([
        inv(1, {
          summary: { totalWithheldAmount: "20.00", totalGrossValue: "104.00" },
        }),
      ]),
    );
    await sync();
    expect(await expenseRows()).toHaveLength(1);
    expect(await flagRows()).toEqual([]);
    const [row] = await rows();
    expect(row!.documentId).toBe(existing.id);
  });

  it("books beside a typed-in expense of the amount paid (104.00), with a suggestion card", async () => {
    await seedBill(db(), orgId, {
      total: "104.00",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "",
      expenseDate: `${new Date().getUTCFullYear()}-03-10`,
    });
    m.requestPage.mockResolvedValueOnce(
      page([
        inv(1, {
          summary: { totalWithheldAmount: "20.00", totalGrossValue: "104.00" },
        }),
      ]),
    );
    await sync();
    expect(await expenseRows()).toHaveLength(2);
    expect((await flagRows()).map((f) => f.kind)).toEqual(["suggested_match"]);
  });

  it("fees and withholding together", async () => {
    const { exp } = await run({
      summary: {
        totalFeesAmount: "3.00",
        totalWithheldAmount: "20.00",
        totalGrossValue: "107.00",
      },
    });
    expect(exp.total).toBe("127.00");
  });

  it("deductions give a negative difference: no item, amounts in the notes", async () => {
    const { exp, items } = await run({
      summary: { totalDeductionsAmount: "5.00", totalGrossValue: "119.00" },
    });
    expect(exp.total).toBe("124.00");
    expect(items).toHaveLength(1);
    expect(exp.internalNotes).toContain("deductions 5.00");
  });

  it("a formula that does not hold adds no item and writes the amounts in the notes", async () => {
    const { exp, items } = await run({
      summary: { totalFeesAmount: "3.00", totalGrossValue: "999.00" },
    });
    expect(exp.total).toBe("124.00");
    expect(items).toHaveLength(1);
    expect(exp.internalNotes).toContain("fees 3.00");
  });

  it("a document with no extras keeps one item per VAT group and no notes", async () => {
    const { exp, items } = await run({});
    expect(exp.total).toBe("124.00");
    expect(items).toHaveLength(1);
    expect(exp.internalNotes).not.toMatch(/fees|deductions|withheld/);
    expect(await flagRows()).toEqual([]);
  });

  describe("an amount the expense cannot hold opens an amount-mismatch flag", () => {
    const expectOneFlag = async (expenseId: string) => {
      const flags = await flagRows();
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({
        kind: "amount_mismatch",
        status: "open",
        documentId: expenseId,
      });
      expect(flags[0]!.inboxItemId).toBeTruthy();
      return flags[0]!;
    };

    it("deductions bigger than the fees", async () => {
      const { exp } = await run({
        summary: { totalDeductionsAmount: "5.00", totalGrossValue: "119.00" },
      });
      const flag = await expectOneFlag(exp.id);
      expect(flag.detailJson).toEqual({
        documentAmount: "119.00",
        canonicalAmount: "124.00",
        documentVat: "24.00",
        canonicalVat: "24.00",
        reason: "lines_differ",
      });
    });

    it("a sum that does not match the gross value", async () => {
      const { exp } = await run({
        summary: { totalFeesAmount: "3.00", totalGrossValue: "999.00" },
      });
      await expectOneFlag(exp.id);
    });

    it("a gross value that is off by more than a cent with no extras", async () => {
      const { exp } = await run({ summary: { totalGrossValue: "130.00" } });
      expect(exp.total).toBe("124.00");
      await expectOneFlag(exp.id);
    });

    it("is raised once, even when the sync runs again", async () => {
      m.requestPage.mockResolvedValue(
        page([inv(1, { summary: { totalGrossValue: "130.00" } })]),
      );
      await sync();
      await sync();
      expect(await flagRows()).toHaveLength(1);
    });

    it("not for withholding alone", async () => {
      await run({
        summary: { totalWithheldAmount: "20.00", totalGrossValue: "104.00" },
      });
      expect(await flagRows()).toEqual([]);
    });

    it("not for a gross value within a cent", async () => {
      await run({ summary: { totalGrossValue: "124.01" } });
      expect(await flagRows()).toEqual([]);
    });
  });
});

describe("a document that is already cancelled when first seen", () => {
  it("is stored ignored with its reason and never drafted", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { cancelledByMark: mark(51) })]),
    );
    await sync();
    const [row] = await rows();
    expect(row!.status).toBe(3);
    expect(row!.ignoreReason).toBe("cancelled_in_source");
    expect(await expenseRows()).toHaveLength(0);
    expect(await flagRows()).toHaveLength(0);
  });

  it("still links to the expense the user already has, and flags it", async () => {
    await seedBill(db(), orgId, {
      supplierInvoiceNumber: "A 0001",
      contactVatNumber: "123456789",
      expenseDate: `${new Date().getUTCFullYear()}-03-10`,
      total: "124.00",
    });
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { cancelledByMark: mark(51), aa: "0001" })]),
    );
    await sync();
    const [row] = await rows();
    expect(row!.documentId).not.toBeNull();
    expect(await expenseRows()).toHaveLength(1);
    expect((await flagRows()).map((f) => f.kind)).toEqual([
      "cancelled_in_source",
    ]);
  });

  it("repair does not draft a stored row whose payload says it was cancelled", async () => {
    // A foreign amount waits for its rate, at the first sync and its repair.
    m.fx.mockRejectedValue(new Error("rates unavailable"));
    m.requestPage.mockResolvedValueOnce(page([inv(1, { currency: "USD" })]));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    m.fx.mockResolvedValue({ rate: 1 });
    await db()
      .update(inboxItems)
      .set({
        rawPayloadJson: {
          ...((await rows())[0]!.rawPayloadJson as object),
          cancelledByMark: mark(51),
        },
      })
      .where(eq(inboxItems.orgId, orgId));
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    const [row] = await rows();
    expect(row!.status).toBe(3);
    expect(row!.ignoreReason).toBe("cancelled_in_source");
    expect(await expenseRows()).toHaveLength(0);
  });
});

describe("records are never lost on a full attempts map", () => {
  const fullAttempts = () =>
    Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [mark(1000 + i), 1]),
    );

  it("a new failing MARK is left uncounted, nothing is evicted, and the baseline holds", async () => {
    await seedCursor({ attempts: fullAttempts() });
    const allow = await refuseStoring(db(), mark(1));
    m.requestPage.mockResolvedValueOnce(page([inv(1)]));
    const result = await sync();
    await allow();
    expect(result.status).toBe("partial");
    const c = await cursor();
    expect(Object.keys(c!.attempts)).toHaveLength(200);
    expect(c!.attempts[mark(1)]).toBeUndefined();
    expect(c!.attempts[mark(1000)]).toBe(1);
    expect(c!.baselineMark).toBe("0");
  });

  it("a manual run moves the baseline just below the smallest MARK that gave up and drops the token", async () => {
    await seedCursor({
      baselineMark: mark(90),
      maxMarkSeen: mark(90),
      attempts: { [mark(70)]: 5, [mark(80)]: 5, [mark(85)]: 2 },
      continuation: {
        nextPartitionKey: "pk",
        nextRowKey: "rk",
        savedAt: new Date().toISOString(),
      },
    });
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync("manual");
    const call = m.requestPage.mock.calls[0]!;
    expect(call[2].mark).toBe(String(BigInt(mark(70)) - BigInt(1)));
    expect(call[2].continuation).toBeUndefined();
  });

  it("a manual run with nothing given up leaves the baseline alone", async () => {
    await seedCursor({
      baselineMark: mark(90),
      maxMarkSeen: mark(90),
      attempts: { [mark(85)]: 2 },
    });
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync("manual");
    expect(m.requestPage.mock.calls[0]![2].mark).toBe(mark(90));
  });

  it("a scheduled run keeps the baseline even when records gave up", async () => {
    await seedCursor({
      baselineMark: mark(90),
      maxMarkSeen: mark(90),
      attempts: { [mark(70)]: 5 },
    });
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync("schedule");
    expect(m.requestPage.mock.calls[0]![2].mark).toBe(mark(90));
  });
});

describe("repair is not starved by rows that stay unmatched on purpose", () => {
  it("reaches a row that needs an expense behind 500 manual-type rows", async () => {
    m.fx.mockRejectedValueOnce(new Error("rates unavailable"));
    // A foreign amount waits for its rate.
    m.requestPage.mockResolvedValueOnce(page([inv(1, { currency: "USD" })]));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    const [target] = await rows();
    const manual = { ...(target!.rawPayloadJson as object) } as {
      invoiceHeader: Record<string, unknown>;
    };
    manual.invoiceHeader = { ...manual.invoiceHeader, invoiceType: "13.1" };
    const filler = Array.from({ length: 501 }, (_, i) => ({
      direction: "purchase" as const,
      orgId,
      kind: "bill" as const,
      isReceipt: true,
      source: target!.source,
      externalRef: mark(5000 + i),
      amount: "10.00",
      currency: "EUR",
      issueDate: target!.issueDate,
      rawPayloadJson: manual,
      buildFailure: "supplier_required" as const,
      // Older than the target, so a plain oldest-first batch is all filler.
      createdAt: new Date(Date.now() - 1_000_000 + i),
    }));
    await db()
      .update(inboxItems)
      .set({ createdAt: new Date() })
      .where(eq(inboxItems.id, target!.id));
    await db().insert(inboxItems).values(filler);
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
  });
});

describe("control characters in names and numbers", () => {
  const messy = () =>
    inv(1, {
      issuerName: "  Acme\nTrading\tLtd\r\n",
      issuerVat: "123\n456789",
      aa: "00\t1",
    });

  it("the mapper turns them into spaces before it cuts", () => {
    const rec = toSourceRecord(messy(), "received");
    expect(rec.counterpartyName).toBe("Acme Trading Ltd");
    expect(rec.counterpartyTaxId).toBe("123 456789");
    expect(rec.documentNumber).toBe("A 00 1");
    const long = toSourceRecord(
      inv(2, { issuerName: `${"x".repeat(254)}\n${"y".repeat(10)}` }),
      "received",
    );
    expect(long.counterpartyName).toBe(`${"x".repeat(254)} `.slice(0, 255));
  });

  it("the record is accepted by the inbox module and stored clean", async () => {
    const outcome = await ingestSourceRecord(
      orgId,
      toSourceRecord(messy(), "received"),
      {
        manualOnly: true,
      },
    );
    expect(outcome.kind).toBe("unmatched");
    const [row] = await rows();
    expect(row!.counterpartyName).toBe("Acme Trading Ltd");
    expect(row!.documentNumber).toBe("A 00 1");
  });

  it("a sync run stores it instead of failing the record", async () => {
    m.requestPage.mockResolvedValueOnce(page([messy()]));
    await sync();
    expect(await rows()).toHaveLength(1);
    expect((await cursor())!.baselineMark).toBe(mark(1));
  });

  it("a 4096-character supplier name is stored cut and drafts the expense", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1, { issuerName: "n".repeat(4096) })]),
    );
    await sync();
    const [row] = await rows();
    expect(row!.counterpartyName).toHaveLength(255);
    const { exp } = await onlyExpense();
    expect(exp.total).toBe("124.00");
  });
});

describe("repair skips rows that cannot be drafted, in the query", () => {
  const syncAgain = async () => {
    m.requestPage.mockResolvedValueOnce(page([]));
    await sync();
  };
  async function stuckBehind(
    extra: (ids: string[]) => Promise<void>,
    fillers = 501,
    repair = syncAgain,
  ) {
    m.fx.mockRejectedValueOnce(new Error("rates unavailable"));
    m.requestPage.mockResolvedValueOnce(page([inv(1, { currency: "USD" })]));
    await sync();
    // A foreign amount waits for its rate, so nothing is booked yet.
    expect(await expenseRows()).toHaveLength(0);
    const [target] = await rows();
    await db()
      .update(inboxItems)
      .set({ createdAt: new Date() })
      .where(eq(inboxItems.id, target!.id));
    const filler = Array.from({ length: fillers }, (_, i) => ({
      direction: "purchase" as const,
      orgId,
      kind: "bill" as const,
      source: target!.source,
      externalRef: mark(6000 + i),
      amount: "10.00",
      currency: "EUR",
      issueDate: target!.issueDate,
      rawPayloadJson: target!.rawPayloadJson,
      createdAt: new Date(Date.now() - 1_000_000 + i),
    }));
    const inserted = await db()
      .insert(inboxItems)
      .values(filler)
      .returning({ id: inboxItems.id });
    await extra(inserted.map((r) => r.id));
    await repair();
  }

  it("a full batch of rows in an unsupported currency does not hide a repairable row", async () => {
    const batch = 5;
    const repair = () =>
      completeUnfinished(
        sourceRecords(orgId),
        orgId,
        emptyCursor(
          "2026-01-01",
          "production",
          accountKeyFor("user1", "production"),
          1,
        ),
        emptyCounts(),
        "received",
        batch,
      );
    await stuckBehind(
      async () => {
        await db()
          .update(inboxItems)
          .set({ currency: "XXX" })
          .where(eq(inboxItems.externalRef, inboxItems.externalRef));
        await db()
          .update(inboxItems)
          .set({ currency: "USD" })
          .where(eq(inboxItems.externalRef, mark(1)));
      },
      batch,
      repair,
    );
    expect(await expenseRows()).toHaveLength(0);
    // The first batch decided its rows for good, so the next one reaches on.
    await repair();
    expect(await expenseRows()).toHaveLength(1);
  });

  it("501 rows with an open flag do not hide a repairable row", async () => {
    await stuckBehind(async (ids) => {
      await db()
        .insert(documentFlags)
        .values(
          ids.map((id) => ({
            orgId,
            kind: "possible_duplicate" as const,
            inboxItemId: id,
          })),
        );
    });
    expect(await expenseRows()).toHaveLength(1);
  });
});

describe("events that are not used", () => {
  it("one without a MARK does not hold the baseline; a rejected record without a MARK does", async () => {
    m.requestPage.mockResolvedValueOnce(
      page([inv(1)], {
        paymentMethods: [{ paymentMethodMark: undefined }],
        incomeClassifications: [{ classificationMark: undefined }],
        expensesClassifications: [{ classificationMark: undefined }],
      } as never),
    );
    const ok = await sync();
    expect(ok.status).toBe("completed");
    expect((await cursor())!.baselineMark).toBe(mark(1));

    m.requestPage.mockResolvedValueOnce(
      page([inv(2)], {
        rejected: [
          { list: "invoices", index: 1, mark: null, paths: [], reasons: [] },
        ],
      }),
    );
    const held = await sync();
    expect(held.status).toBe("partial");
    expect((await cursor())!.baselineMark).toBe(mark(1));
  });
});
