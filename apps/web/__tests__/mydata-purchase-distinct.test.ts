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
import { documentFlags, expenses, inboundDocuments } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// Two purchases of one supplier with different numbers are two documents: both
// are booked and nothing is flagged. A number missing on one side still holds
// the record. No test here calls the tax authority.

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
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/request-docs",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../lib/country/providers/gr/integrations/mydata/inbound/request-docs")
      >();
    return {
      ...actual,
      requestPage: (c: unknown, op: string, q: unknown) =>
        op === "RequestTransmittedDocs"
          ? m.transmitted(c, op, q)
          : m.received(c, op, q),
    };
  },
);

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);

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
// The issuer ("Supplier SA") is the supplier; the business is the counterpart.
const bought = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { type: "14.2", lines: NO_VAT, ...spec });

const expenseRows = () =>
  db().select().from(expenses).where(eq(expenses.orgId, orgId));
const sourceRows = () =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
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

describe("AC-1 (#739): two purchases from one supplier with different numbers and amounts are both booked", () => {
  const second = (extra: Parameters<typeof bought>[1] = {}) =>
    bought(2, {
      lines: [{ net: "50.00", vat: "0.00", cat: "7" }],
      aa: "0002",
      date: `${year}-03-12`,
      ...extra,
    });
  const mailboxBill = (overrides: Parameters<typeof seedExpense>[2] = {}) =>
    seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "INV-9",
      total: "55.00",
      subtotal: "55.00",
      taxAmount: "0.00",
      taxRate: "0.00",
      expenseDate: `${year}-03-12`,
      source: "mailbox",
      ...overrides,
    });

  it("connector vs connector, in one sync", async () => {
    next(bought(1), second());
    await sync();

    const found = await expenseRows();
    expect(found.map((e) => e.total).sort()).toEqual(["100.00", "50.00"]);
    expect(await flagRows()).toHaveLength(0);
    const ids = (await sourceRows()).map((s) => s.matchedExpenseId);
    expect(ids.every((id) => id !== null)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it("connector vs connector, in two syncs", async () => {
    next(bought(1));
    await sync();
    next(second({ date: `${year}-03-11` }));
    await sync();

    expect(await expenseRows()).toHaveLength(2);
    expect(await flagRows()).toHaveLength(0);
  });

  it("mailbox vs connector", async () => {
    const mail = await mailboxBill();
    next(bought(1));
    await sync();

    const found = await expenseRows();
    expect(found).toHaveLength(2);
    expect(found.find((e) => e.id === mail.id)?.total).toBe("55.00");
    expect(await flagRows()).toHaveLength(0);
    const [row] = await sourceRows();
    expect(row.matchedExpenseId).not.toBe(mail.id);
  });

  it("a mailbox expense with no number is booked beside, with a suggestion card", async () => {
    await mailboxBill({
      supplierInvoiceNumber: null,
      total: "100.00",
      subtotal: "100.00",
    });
    next(bought(1));
    await sync();

    expect(await expenseRows()).toHaveLength(2);
    expect((await flagRows()).map((f) => f.kind)).toEqual(["suggested_match"]);
  });
});
