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
  documentLinks,
  documents,
  inboxItems,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// Supplier credits from records are linked to their bills; tax authority is mocked.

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
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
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
const SLUG = "purchase-credit";

const linksOf = () =>
  db().select().from(documentLinks).where(eq(documentLinks.orgId, orgId));
const credit = (n: number, total: [string, string], correlated: number[]) =>
  bought(n, {
    type: "5.1",
    lines: [{ net: total[0], vat: total[1] }],
    correlated: correlated.map(mark),
  });
const billOf = (all: Awaited<ReturnType<typeof billsOf>>, total: string) =>
  all.find((d) => d.kind === "bill" && d.payableTotal === total)!;

describe("a supplier credit from a record", () => {
  it("B12: takes what the bill can take and leaves the rest unlinked", async () => {
    received(bought(1), credit(2, ["161.29", "38.71"], [1]));
    await sync();
    const all = await billsOf();
    expect(all.map((d) => [d.kind, d.payableTotal])).toEqual([
      ["bill", "124.00"],
      ["supplier_credit", "200.00"],
    ]);
    expect(await linksOf()).toMatchObject([
      { type: "credits", toDocumentId: all[0].id, amount: "124.00" },
    ]);
  });

  it("B14: a credit before its bill is linked when the bill arrives", async () => {
    received(credit(2, ["50.00", "12.00"], [1]));
    await sync();
    expect(await billsOf()).toHaveLength(1);
    expect(await linksOf()).toEqual([]);
    received(bought(1));
    await sync();
    expect(await linksOf()).toMatchObject([{ amount: "62.00" }]);
  });

  it("B15: a credit of two bills is linked to both without amounts", async () => {
    received(
      bought(1),
      bought(3, { lines: [{ net: "200.00", vat: "48.00" }] }),
      credit(2, ["50.00", "12.00"], [1, 3]),
    );
    await sync();
    const all = await billsOf();
    const links = await linksOf();
    expect(links.map((l) => l.amount)).toEqual([null, null]);
    expect(links.map((l) => l.toDocumentId).sort()).toEqual(
      [billOf(all, "124.00").id, billOf(all, "248.00").id].sort(),
    );
    expect(await flagsOf()).toEqual([]);
  });
});
