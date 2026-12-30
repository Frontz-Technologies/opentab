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
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  creditNotes,
  documentFlags,
  expenses,
  inboundDocuments,
  invoices,
  organisations,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  seedCreditNote,
  seedInvoice,
  seedOrg,
} from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// The sales path of the sync, with the real builders: settle through the one
// engine. The only network function is replaced.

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

const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
/** A sale of 124.00 (24.00 VAT) numbered A 0040, with the UID of its document. */
const sale = (n: number, uid: string, spec: InvoiceSpec = {}) => ({
  ...invoice(mark(n), { counterpartVat: "987654321", aa: "0040", ...spec }),
  uid,
});
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const nextSales = (...docs: ReturnType<typeof sale>[]) =>
  m.transmitted.mockResolvedValueOnce(page(docs));
const invoiceRows = () =>
  db().select().from(invoices).where(eq(invoices.orgId, orgId));
const sourceRows = () =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const creditRows = () =>
  db().select().from(creditNotes).where(eq(creditNotes.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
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
  return (row?.c as { failed: { mark: string; code: string }[] }).failed;
};

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `settle-sale-prod-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
});

describe("sales settle through the engine, in the sync", () => {
  it("PS-1 links a transmitted sale to an equal typed invoice and makes none", async () => {
    const typed = await seedInvoice(db(), orgId);
    nextSales(sale(1, "UID-1"));
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    expect(await sourceRows()).toMatchObject([
      { matchedInvoiceId: typed.id, status: INBOUND_DOCUMENT_STATUS.MATCHED },
    ]);
  });

  it("PS-2 links the second MARK of one UID to the invoice the first one made", async () => {
    nextSales(sale(1, "UID-1"));
    await sync();
    nextSales(sale(2, "UID-1"));
    await sync();
    const [one] = await invoiceRows();
    expect(await invoiceRows()).toHaveLength(1);
    const rows = await sourceRows();
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.matchedInvoiceId).toBe(one.id);
    expect(rows.map((r) => r.linkMethod).sort()).toEqual(["new", "uid"]);
    expect(await failed()).toEqual([]);
  });

  it("PS-3 reviews a second MARK with another amount, and a later run builds nothing", async () => {
    nextSales(sale(1, "UID-1"));
    await sync();
    nextSales(
      sale(2, "UID-1", { lines: [{ net: "200.00", vat: "48.00", cat: "1" }] }),
    );
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    const unmatched = (await sourceRows()).filter(
      (r) => r.status === INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
    expect(unmatched).toHaveLength(1);
    const [flag] = await flagRows();
    expect(flag.kind).toBe("number_conflict");
    expect(flag.detailJson).toMatchObject({
      reason: "source_differs",
      differences: expect.arrayContaining([
        expect.objectContaining({ field: "amount" }),
      ]),
    });
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    expect(await flagRows()).toHaveLength(1);
  });

  it("PS-4 the repair of an unmatched sale decides again and builds", async () => {
    await db()
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, orgId));
    nextSales(sale(1, "UID-1"));
    await sync();
    expect(await invoiceRows()).toHaveLength(0);
    expect(await failed()).toMatchObject([{ code: "org_currency_not_eur" }]);
    await db()
      .update(organisations)
      .set({ defaultCurrency: "EUR" })
      .where(eq(organisations.id, orgId));
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    expect(await flagRows()).toHaveLength(0);
  });

  it("PS-5 a sale credit note: a typed one is linked, a new one is built and its second MARK links to it", async () => {
    const note = (n: number, uid: string, spec: InvoiceSpec = {}) =>
      sale(n, uid, { type: "5.1", aa: "0001", ...spec });
    const typed = await seedCreditNote(db(), orgId, {
      creditNoteNumber: "A 0001",
    });
    nextSales(note(1, "UID-C1"));
    await sync();
    expect(await creditRows()).toHaveLength(1);
    expect(await sourceRows()).toMatchObject([
      { matchedCreditNoteId: typed.id },
    ]);
    nextSales(note(2, "UID-C2", { aa: "0002" }));
    await sync();
    nextSales(note(3, "UID-C2", { aa: "0002" }));
    await sync();
    expect(await creditRows()).toHaveLength(2);
    const second = (await sourceRows()).filter((r) =>
      ["UID-C2"].includes(r.sourceUid ?? ""),
    );
    expect(second).toHaveLength(2);
    expect(new Set(second.map((r) => r.matchedCreditNoteId)).size).toBe(1);
    expect(second.map((r) => r.linkMethod).sort()).toEqual(["new", "uid"]);
    expect(await failed()).toEqual([]);
  });

  it("PS-8 a record whose invoice cannot be built does not stop the page", async () => {
    nextSales(
      sale(1, "UID-1", { net: "50.00" }),
      sale(2, "UID-2", { aa: "0041" }),
    );
    await sync();
    expect(await invoiceRows()).toHaveLength(1);
    expect(await failed()).toMatchObject([{ code: "totals_mismatch" }]);
  });

  it("a sale never becomes an expense", async () => {
    nextSales(sale(1, "UID-1"), sale(2, "UID-2", { aa: "0041" }));
    await sync();
    expect(await db().select().from(expenses)).toHaveLength(0);
  });
});
