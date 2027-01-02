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
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, documents, inboxItems } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  token,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// A sale issued again under the number of a cancelled one is a new sale.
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

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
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

const { runMydataSync } = await import("./helpers/sync");
const { getOutputVat, getRevenue } = await import("../lib/reports/queries");

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const db = () => dbHolder.current;

const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
/** "A 40" of one day: every issue of it carries the same UID at the tax office. */
const a40 = (n: number, net = "100.00", spec: InvoiceSpec = {}) => ({
  ...invoice(mark(n), {
    counterpartVat: "987654321",
    series: "A",
    aa: "40",
    lines: [{ net, vat: (Number(net) * 0.24).toFixed(2), cat: "1" }],
    ...spec,
  }),
  uid: "UID-A40",
});
const cancel = (n: number) => ({
  invoiceMark: mark(n),
  cancellationMark: mark(900 + n),
  cancellationDate: "2026-03-11",
});

const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const next = (...pages: Parameters<typeof page>[]) => {
  for (const p of pages) m.transmitted.mockResolvedValueOnce(page(...p));
};

const invoiceRows = () =>
  db()
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.kind, "invoice")));
const openCards = () =>
  db()
    .select()
    .from(documentFlags)
    .where(
      and(eq(documentFlags.orgId, orgId), eq(documentFlags.status, "open")),
    );
const rows = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));

/** One live invoice of `net`, once in revenue and VAT, and the old ones void. */
async function expectOneLive(net: number, voided = 1) {
  const docs = await invoiceRows();
  expect(docs.map((d) => d.status).sort()).toEqual([
    "issued",
    ...Array<string>(voided).fill("void"),
  ]);
  const [start, end] = [new Date("2026-01-01"), new Date("2026-12-31")];
  expect((await getRevenue(orgId, start, end, db())).total).toBeCloseTo(net, 2);
  const vat = await getOutputVat(orgId, start, end, db());
  expect(vat.reduce((sum, r) => sum + r.taxableBase, 0)).toBeCloseTo(net, 2);
  expect(await openCards()).toEqual([]);
}

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `reissue-${++slug}`);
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

describe.each([
  ["the same amount", "100.00"],
  ["another amount", "200.00"],
])("a reissue with %s", (_name, net) => {
  const value = Number(net);

  it("in the page of the cancellation is booked", async () => {
    next([[a40(1)]]);
    await sync();
    next([[a40(2, net)], { cancelledInvoices: [cancel(1)] }]);
    await sync();
    await expectOneLive(value);
  });

  it("on a later page of the run is booked", async () => {
    next([[a40(1)]]);
    await sync();
    next(
      [[], { cancelledInvoices: [cancel(1)], continuation: token(1) }],
      [[a40(2, net)]],
    );
    await sync();
    await expectOneLive(value);
  });

  it("in a later run is booked", async () => {
    next([[a40(1)]]);
    await sync();
    next([[], { cancelledInvoices: [cancel(1)] }]);
    await sync();
    next([[a40(2, net)]]);
    await sync();
    await expectOneLive(value);
  });
});

describe("a reissue read before the cancellation", () => {
  const readOldNewCancel = async (net: string) => {
    next([[a40(1)]]);
    await sync();
    next([[a40(2, net)]]);
    await sync();
    next([[], { cancelledInvoices: [cancel(1)] }]);
    await sync();
    await sync();
  };

  it("with the same amount is counted once", async () => {
    await readOldNewCancel("100.00");
    const docs = await invoiceRows();
    expect(docs.map((d) => d.status)).toEqual(["issued"]);
    expect(await openCards()).toEqual([]);
  });

  it("with another amount is booked once the old one is void", async () => {
    await readOldNewCancel("200.00");
    await expectOneLive(200);
  });
});

describe("a cancelled record stays cancelled", () => {
  it("read again it makes no new invoice", async () => {
    next([[a40(1)]]);
    await sync();
    next([[], { cancelledInvoices: [cancel(1)] }]);
    await sync();
    next([[a40(1)], { cancelledInvoices: [cancel(1)] }]);
    await sync();
    expect((await invoiceRows()).map((d) => d.status)).toEqual(["void"]);
    expect(await rows()).toHaveLength(1);
  });

  it("two cancelled and one new leave one live invoice", async () => {
    next([[a40(1)]]);
    await sync();
    next([[a40(2)], { cancelledInvoices: [cancel(1)] }]);
    await sync();
    next([[a40(3, "300.00")], { cancelledInvoices: [cancel(2)] }]);
    await sync();
    await expectOneLive(300, 2);
  });
});
