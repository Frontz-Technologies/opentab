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
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// Unreconciled purchases are never linked or booked: they get their own flag and
// the reason stays on the row. The only network function is mocked.

import { purchasesOf, seedBill } from "./helpers/purchase-view";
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
    fx: vi.fn(),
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
    requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
      op === "RequestTransmittedDocs"
        ? m.transmitted(c, op, q)
        : m.received(c, op, q),
  };
});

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
const TWO_LINES: InvoiceSpec["lines"] = [
  { net: "100.00", vat: "0.00", cat: "7" },
  { net: "100.00", vat: "24.00", cat: "1" },
];
const classify = (
  inv: ReturnType<typeof invoice>,
  line: number,
  category: string,
) => {
  inv.invoiceDetails[line]!.expensesClassification = [
    { classificationType: "X", classificationCategory: category },
  ] as never;
  return inv;
};
// A cost line, and a line that repeats its base with the VAT the buyer calculates.
const reconciled = (n: number, spec: InvoiceSpec = {}) =>
  classify(
    classify(
      invoice(mark(n), { type: "14.1", lines: TWO_LINES, ...spec }),
      0,
      "category2_1",
    ),
    1,
    "category2_95",
  );

const expenseRows = () => purchasesOf(db(), orgId);
const sourceRows = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const next = (...docs: ReturnType<typeof invoice>[]) =>
  m.transmitted.mockResolvedValueOnce(page(docs));
// A server that honours the requested MARK: only records above it come back,
// so a re-read happens only when the cursor was rewound.
const serve = (
  direction: "received" | "transmitted",
  ...docs: ReturnType<typeof invoice>[]
) =>
  m[direction].mockImplementation(
    async (_c: unknown, _op: string, q: unknown) =>
      page(
        docs.filter(
          (d) => BigInt(d.mark) > BigInt((q as { mark: string }).mark),
        ),
      ),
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
  orgId = await seedOrg(db(), `purchase-sync-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
  m.fx.mockReset();
  m.fx.mockResolvedValue({ rate: 1 });
});

const seedMine = (total: string) =>
  seedBill(db(), orgId, {
    contactName: "Supplier SA",
    contactVatNumber: "123456789",
    supplierInvoiceNumber: "A 0001",
    expenseDate: `${year}-03-10`,
    total,
    subtotal: total,
    taxAmount: "0.00",
    taxRate: "0.00",
  });

describe("AC-6: a record that does not reconcile is flagged by its own kind", () => {
  const cases: [string, () => ReturnType<typeof invoice>][] = [
    [
      "supplier_vat_charged",
      () =>
        invoice(mark(1), {
          type: "14.2",
          lines: [{ net: "100.00", vat: "24.00" }],
        }),
    ],
    [
      "base_differs",
      () =>
        reconciled(1, {
          lines: [
            { net: "100.00", vat: "0.00", cat: "7" },
            { net: "100.00", vat: "24.00", cat: "1" },
            { net: "50.00", vat: "12.00", cat: "1" },
          ],
        }),
    ],
    ["totals_differ", () => reconciled(1, { net: "50.00" })],
    ["gross_differs", () => reconciled(1, { gross: "230.00" })],
    [
      "extra_charges",
      () => reconciled(1, { summary: { totalFeesAmount: "5.00" } }),
    ],
  ];

  it.each(cases)("%s", async (reason, factory) => {
    next(factory());
    await sync();
    const rows = await sourceRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reviewReason).toBe(reason);
    expect(rows[0]!.documentId).toBeNull();
    expect(rows[0]!.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(await expenseRows()).toHaveLength(0);
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      kind: "source_review",
      inboxItemId: rows[0]!.id,
      status: "open",
      documentId: null,
    });
  });

  it("a second sync adds no second flag", async () => {
    const inv = invoice(mark(1), {
      type: "14.2",
      lines: [{ net: "100.00", vat: "24.00" }],
    });
    next(inv);
    await sync();
    next(inv);
    await sync();
    expect(await sourceRows()).toHaveLength(1);
    expect(await flagRows()).toHaveLength(1);
  });
});

describe("AC-6: the user's own expense is a candidate on the flag, never linked", () => {
  it("names the candidate on the flag and leaves the row unmatched", async () => {
    const mine = await seedMine("124.00");
    next(
      invoice(mark(1), {
        type: "14.2",
        lines: [{ net: "100.00", vat: "24.00" }],
      }),
    );
    await sync();
    expect(await expenseRows()).toHaveLength(1);
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0]!.kind).toBe("source_review");
    expect(flags[0]!.documentId).toBe(mine.id);
    expect((await sourceRows())[0]!.documentId).toBeNull();
  });
});

describe("AC-6: Mark as done on a review flag", () => {
  it("ignores the source row and books nothing", async () => {
    next(
      invoice(mark(1), {
        type: "14.2",
        lines: [{ net: "100.00", vat: "24.00" }],
      }),
    );
    await sync();
    const [flag] = await flagRows();
    const { resolveFlag } = await import("./helpers/inbox-writers");
    const result = await resolveFlag(orgId, flag!.id, "dismiss");
    expect(result.kind).toBe("dismissed");
    expect((await sourceRows())[0]!.status).toBe(INBOX_ITEM_STATUS.IGNORED);
    expect(await expenseRows()).toHaveLength(0);
  });
});
