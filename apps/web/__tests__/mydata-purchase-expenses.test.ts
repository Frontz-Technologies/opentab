import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { allDocuments } from "./helpers/all-documents";
import { purchasesOf, purchaseLines, seedBill } from "./helpers/purchase-view";
import { and, asc, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  documentFlags,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg, resolveWithShownAmounts } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// Buyer-type records (13.x, 14.1-14.4, 14.30, 16.1; 13.31/14.31 as credits)
// become the issuer's expense with VAT per type; tax authority is mocked.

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
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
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
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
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
const { searchDocuments } = await import("@/lib/inbox");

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
const NO_VAT: InvoiceSpec["lines"] = [{ net: "100.00", vat: "0.00", cat: "7" }];
const WITH_VAT: InvoiceSpec["lines"] = [{ net: "100.00", vat: "24.00" }];
// The issuer ("Supplier SA") is the supplier; the business is the counterpart.
const bought = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { type: "14.2", lines: NO_VAT, ...spec });

const expenseRows = () => purchasesOf(db(), orgId);
const sourceRows = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const itemsOf = (expenseId: string) => purchaseLines(db(), expenseId);
const failed = async () => {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, MYDATA_CONNECTOR.transmitted),
      ),
    );
  return (row?.c as { failed: unknown[] }).failed;
};
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const next = (...docs: ReturnType<typeof invoice>[]) =>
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
  orgId = await seedOrg(db(), `purchase-sync-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
});

describe("AC-1: the issuer is the supplier", () => {
  it("14.2 becomes an expense of the issuer, and the stored row names the issuer", async () => {
    next(bought(1));
    await sync();
    const [e] = await expenseRows();
    expect(e).toMatchObject({
      counterpartyName: "Supplier SA",
      total: "100.00",
      taxAmount: "0.00",
      integration: "mydata",
    });
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      counterpartyName: "Supplier SA",
      counterpartyTaxId: "123456789",
      documentId: e.id,
    });
  });

  it("13.1 with an issuer that has no VAT number: name only, no contact", async () => {
    next(bought(1, { type: "13.1", issuerVat: "", lines: WITH_VAT }));
    await sync();
    const [e] = await expenseRows();
    expect(e.counterpartyName).toBe("Supplier SA");
    expect(e.contactId).toBeNull();
    expect(await failed()).toEqual([]);
  });

  it("1.1 transmitted is still a sale: no expense", async () => {
    next(bought(1, { type: "1.1" }));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
  });

  it("a same-supplier expense with another number is another bill: both are booked, no flag", async () => {
    await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: null,
      expenseDate: `${year}-03-12`,
      total: "55.00",
    });
    next(bought(1));
    await sync();
    expect(await expenseRows()).toHaveLength(2);
    expect(await flagRows()).toEqual([]);
  });

  it("a same-supplier expense within 7 days with no number is booked beside, with a suggestion card", async () => {
    await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: null,
      supplierInvoiceNumber: null,
      expenseDate: `${year}-03-12`,
      total: "100.00",
    });
    next(bought(1));
    await sync();
    expect(await expenseRows()).toHaveLength(2);
    expect((await flagRows()).map((f) => f.kind)).toEqual(["suggested_match"]);
  });
});

describe("use the source total on a transmitted purchase", () => {
  it("sets the expense to the tax office record's lines and total", async () => {
    const mine = await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "90.00",
      subtotal: "90.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    next(bought(1));
    await sync();
    const [flag] = await flagRows();
    expect(flag).toMatchObject({
      kind: "amount_mismatch",
      documentId: mine.id,
    });
    const { resolveFlag } = await import("./helpers/inbox-writers");
    const { fillMissingVat } = await import(`${base}/fill-vat`);
    expect(
      await resolveWithShownAmounts(db(), orgId, flag.id, fillMissingVat),
    ).toEqual({ kind: "resolved" });
    const [e] = await expenseRows();
    expect(e.total).toBe("100.00");
  });
});

describe("use the source total rebuilds the VAT of a purchase", () => {
  const mismatch = async (spec: InvoiceSpec) => {
    await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "120.00",
      subtotal: "120.00",
      taxAmount: "0.00",
      taxRate: "0.00",
      // An older document names a foreign supplier with its prefix.
      ...(spec.issuerCountry && {
        contactVatNumber: `${spec.issuerCountry}123456789`,
      }),
    });
    next(bought(1, spec));
    await sync();
    const [flag] = await flagRows();
    // Not repaired yet: the stored row still names the business.
    await db()
      .update(inboxItems)
      .set({ counterpartyName: "Client SA" })
      .where(eq(inboxItems.orgId, orgId));
    const { resolveFlag } = await import("./helpers/inbox-writers");
    const { fillMissingVat } = await import(`${base}/fill-vat`);
    await resolveWithShownAmounts(db(), orgId, flag.id, fillMissingVat);
    return (await expenseRows())[0];
  };

  it("13.1 from a Greek issuer: net and input VAT", async () => {
    const e = await mismatch({ type: "13.1", lines: WITH_VAT });
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "100.00",
      "24.00",
      "124.00",
    ]);
    expect((await itemsOf(e.id)).map((i) => i.name)).toEqual(["Supplier SA"]);
  });

  it("13.1 from a foreign issuer: gross to cost, tax 0", async () => {
    const e = await mismatch({
      type: "13.1",
      lines: WITH_VAT,
      issuerCountry: "DE",
    });
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "124.00",
      "0.00",
      "124.00",
    ]);
  });
});

describe("a purchase that needs a person is never turned into amounts", () => {
  it("use the source total on a reverse-charge document with VAT is refused", async () => {
    const mine = await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "120.00",
      subtotal: "120.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    // A flag that points at the expense (an older one): the guard must hold.
    const [doc] = await db()
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId,
        kind: "bill",
        source: "mydata_transmitted",
        reviewReason: "supplier_vat_charged",
        externalRef: mark(1),
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: `${year}-03-10`,
        rawPayloadJson: invoice(mark(1), { type: "14.2", lines: WITH_VAT }),
        fetchedAt: new Date(),
      })
      .returning();
    const [flag] = await db()
      .insert(documentFlags)
      .values({
        orgId,
        kind: "amount_mismatch",
        documentId: mine.id,
        inboxItemId: doc.id,
        detailJson: { documentAmount: "124.00", canonicalAmount: "120.00" },
      })
      .returning();
    const { resolveFlag } = await import("./helpers/inbox-writers");
    const { fillMissingVat } = await import(`${base}/fill-vat`);
    expect(
      await resolveWithShownAmounts(db(), orgId, flag.id, fillMissingVat),
    ).toEqual({ kind: "unsupported" });
    expect((await expenseRows())[0].total).toBe("120.00");
  });
});

describe("manual action and sync on a reverse-charge document with VAT", () => {
  it("Create expense refuses it with its own reason", async () => {
    const [row] = await db()
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId,
        kind: "bill",
        source: "mydata_transmitted",
        reviewReason: "supplier_vat_charged",
        externalRef: mark(1),
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: `${year}-03-10`,
        rawPayloadJson: invoice(mark(1), { type: "14.2", lines: WITH_VAT }),
        fetchedAt: new Date(),
      })
      .returning();
    const { createBillFromRecord } = await import("./helpers/inbox-writers");
    expect(await createBillFromRecord(orgId, row.id)).toEqual({
      kind: "unsupported",
      reason: "source_review",
    });
    expect(await expenseRows()).toHaveLength(0);
  });

  it("is not linked to an expense of the same supplier and total: flagged instead", async () => {
    const mine = await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "124.00",
      subtotal: "124.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    next(bought(1, { lines: WITH_VAT }));
    await sync();
    const [row] = await sourceRows();
    expect(row.documentId).toBeNull();
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      kind: "source_review",
      documentId: mine.id,
    });
    expect((await expenseRows()).map((e) => e.id)).toEqual([mine.id]);
  });

  it("cancelled before it was first seen, it is ignored, not flagged", async () => {
    next(bought(1, { lines: WITH_VAT, cancelledByMark: mark(9) }));
    await sync();
    const [row] = await sourceRows();
    expect(row.status).toBe(INBOX_ITEM_STATUS.IGNORED);
    expect(row.ignoreReason).toBe("cancelled_in_source");
    expect(await flagRows()).toHaveLength(0);
  });

  it("is flagged, not failed, even when its totals do not add up", async () => {
    next(bought(1, { lines: WITH_VAT, net: "50.00" }));
    for (let i = 0; i < 6; i++) await sync();
    expect(await failed()).toEqual([]);
    expect(await flagRows()).toHaveLength(1);
    expect(await expenseRows()).toHaveLength(0);
  });
});

describe("AC-6: a row that always fails is left in to do", () => {
  it("after five failed runs it is no longer tried, and stays unmatched", async () => {
    // Net does not match the lines: totals_mismatch on every try.
    next(bought(1, { net: "50.00" }));
    for (let i = 0; i < 5; i++) await sync();
    expect((await failed()).length).toBeGreaterThan(0);
    await sync();
    expect(await failed()).toEqual([]);
    expect(await expenseRows()).toHaveLength(0);
    const [row] = await sourceRows();
    expect(row.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });
});

describe("AC-4: VAT only where the law supports it", () => {
  it("14.2 without VAT: tax 0", async () => {
    next(bought(1));
    await sync();
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "100.00",
      "0.00",
      "100.00",
    ]);
  });

  it("14.2 carrying VAT is flagged once, not booked, not a failure", async () => {
    next(bought(1, { lines: WITH_VAT }));
    await sync();
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      kind: "source_review",
      documentId: null,
    });
    expect(await failed()).toEqual([]);
    const [row] = await sourceRows();
    expect(row.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("13.1 from a Greek issuer books the input VAT", async () => {
    next(bought(1, { type: "13.1", lines: WITH_VAT }));
    await sync();
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "100.00",
      "24.00",
      "124.00",
    ]);
  });

  it("13.1 from a foreign issuer puts the gross to cost with tax 0", async () => {
    next(
      bought(1, {
        type: "13.1",
        lines: WITH_VAT,
        issuerCountry: "DE",
        issuerVat: "DE123456789",
      }),
    );
    await sync();
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "124.00",
      "0.00",
      "124.00",
    ]);
    const [item] = await itemsOf(e.id);
    expect([item.netAmount, item.taxRate, item.taxAmount]).toEqual([
      "124.00",
      "0.00",
      "0.00",
    ]);
  });

  it("14.30 follows the 13.x rule", async () => {
    next(
      bought(1, { type: "14.30", lines: WITH_VAT, issuerCountry: "FR" }),
      bought(2, {
        type: "14.30",
        lines: WITH_VAT,
        issuerName: "Other Supplier SA",
        issuerVat: "111222333",
      }),
    );
    await sync();
    const taxes = (await expenseRows()).map((e) => e.taxAmount).sort();
    expect(taxes).toEqual(["0.00", "24.00"]);
  });

  it("16.1 keeps the VAT as sent and adds the stamp duty as a tax row", async () => {
    next(
      bought(1, {
        type: "16.1",
        lines: WITH_VAT,
        gross: "126.00",
        summary: { totalStampDutyAmount: "2.00" },
      }),
    );
    await sync();
    const [e] = await expenseRows();
    expect([e.taxAmount, e.total]).toEqual(["24.00", "126.00"]);
    expect(await itemsOf(e.id)).toMatchObject([
      { netAmount: "100.00", others: [["stamp_duty", "2.00"]] },
    ]);
  });
});

describe("AC-2: a buyer credit note is a negative expense", () => {
  it("14.31 is negative and not matched to the positive 14.2", async () => {
    next(bought(1), bought(2, { type: "14.31", aa: "0002" }));
    await sync();
    expect((await expenseRows()).map((e) => e.total).sort()).toEqual([
      "-100.00",
      "100.00",
    ]);
    expect(await flagRows()).toHaveLength(0);
  });

  it("13.31 from a Greek issuer is negative with its VAT", async () => {
    next(bought(1, { type: "13.31", lines: WITH_VAT }));
    await sync();
    const [e] = await expenseRows();
    expect([e.taxAmount, e.total]).toEqual(["-24.00", "-124.00"]);
  });
});
