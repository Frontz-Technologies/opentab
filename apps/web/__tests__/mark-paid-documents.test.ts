import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documents,
  fiscalPeriods,
  invoices,
  payments,
} from "@opentab/db/schema";
import { seedInvoice, seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

// "Mark all as paid" over sales issued elsewhere that are stored in `document`.
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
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
const { dispatchInvoice } = await import(`${base}/record-dispatch`);
const { emptyCounts } = await import(`${base}/counts`);
const { previewMarkPaid, confirmMarkPaid } = await import(`${base}/mark-paid`);

const db = () => dbHolder.current;
const CUTOFF = "2026-04-01";
const TODAY = "2026-12-25";
const ON = ["invoice", "credit_note"] as ("invoice" | "credit_note")[];
let teardown: () => Promise<void>;
let orgId: string;
let userId: string;
let slug = 0;
const ctx = () => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  counts: emptyCounts(),
  documentKinds: ON,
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
const pays = () =>
  db().select().from(payments).where(eq(payments.orgId, orgId));
const preview = (cutoff = CUTOFF, kinds = ON) =>
  previewMarkPaid(orgId, cutoff, kinds);
const confirm = (
  expected: { count: number; total: string },
  cutoff = CUTOFF,
  kinds = ON,
) => confirmMarkPaid(orgId, userId, cutoff, expected, { today: TODAY, kinds });

beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `mark-paid-docs-${++slug}`);
  userId = null as unknown as string;
});

describe("mark all as paid over documents issued elsewhere", () => {
  it("21: the preview counts and adds the open balances", async () => {
    await dispatchInvoice(ctx(), sale(1));
    await dispatchInvoice(ctx(), sale(2));
    expect(await preview()).toMatchObject({
      count: 2,
      total: "248.00",
      oldest: "2026-03-10",
      newest: "2026-03-10",
    });
  });

  it("22: one payment each over its open balance, today, no means", async () => {
    await dispatchInvoice(ctx(), sale(1));
    await dispatchInvoice(ctx(), sale(2));
    const result = await confirm({ count: 2, total: "248.00" });
    expect(result).toMatchObject({ status: "done", count: 2, total: "248.00" });
    const p = await pays();
    expect(p).toHaveLength(2);
    expect(p.map((x) => [x.amount, x.paidOn, x.meansCode])).toEqual([
      ["124.00", TODAY, null],
      ["124.00", TODAY, null],
    ]);
    expect((await docs()).map((d) => d.paidTotal)).toEqual([
      "124.00",
      "124.00",
    ]);
  });

  it("23: a credit note lowers what is paid", async () => {
    await dispatchInvoice(ctx(), sale(3));
    await dispatchInvoice(
      ctx(),
      sale(4, {
        type: "5.1",
        correlated: [sale(3).mark],
        lines: [{ net: "50.00", vat: "12.00", cat: "1" }],
      }),
    );
    expect(await preview()).toMatchObject({ count: 1, total: "62.00" });
    await confirm({ count: 1, total: "62.00" });
    expect((await pays())[0].amount).toBe("62.00");
  });

  it("24: withheld tax: 1,040.00 is open and paid", async () => {
    await dispatchInvoice(
      ctx(),
      sale(5, {
        lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
        summary: { totalWithheldAmount: "200.00" },
      }),
    );
    expect(await preview()).toMatchObject({ total: "1040.00" });
    await confirm({ count: 1, total: "1040.00" });
    expect((await pays())[0].amount).toBe("1040.00");
  });

  it("25: paid, own, void, draft and deleted are left out; 26: so is the cutoff day", async () => {
    for (const n of [6, 7, 8, 9, 10, 11]) await dispatchInvoice(ctx(), sale(n));
    await dispatchInvoice(ctx(), sale(12, { date: CUTOFF }));
    const [paid, own, voided, draft, deleted] = (await docs()).slice(0, 5);
    const set = (id: string, v: Partial<typeof documents.$inferInsert>) =>
      db().update(documents).set(v).where(eq(documents.id, id));
    await set(paid.id, { paidTotal: "124.00" });
    await set(own.id, {
      issuer: "opentab",
      origin: "manual",
      integration: null,
    });
    await set(voided.id, { status: "void" });
    await set(draft.id, { status: "draft" });
    await set(deleted.id, { status: "draft", deletedAt: new Date() });
    expect(await preview()).toMatchObject({ count: 1, total: "124.00" });
  });

  it("27: another count refuses all; 28: so does another total", async () => {
    await dispatchInvoice(ctx(), sale(13));
    await dispatchInvoice(ctx(), sale(14));
    expect(await confirm({ count: 1, total: "248.00" })).toMatchObject({
      status: "changed",
      preview: { count: 2 },
    });
    expect(await confirm({ count: 2, total: "124.00" })).toMatchObject({
      status: "changed",
    });
    expect(await pays()).toHaveLength(0);
  });

  it("29: a closed period on today: nothing is written", async () => {
    await dispatchInvoice(ctx(), sale(15));
    await db().insert(fiscalPeriods).values({
      orgId,
      startsOn: "2026-12-01",
      endsOn: "2026-12-31",
      closedAt: new Date(),
    });
    expect(await confirm({ count: 1, total: "124.00" })).toEqual({
      status: "period_closed",
    });
    expect(await pays()).toHaveLength(0);
  });

  it("30: a second confirm finds nothing", async () => {
    await dispatchInvoice(ctx(), sale(16));
    await confirm({ count: 1, total: "124.00" });
    expect(await confirm({ count: 1, total: "124.00" })).toEqual({
      status: "nothing",
    });
    expect(await pays()).toHaveLength(1);
  });

  it("31: another organisation is left out", async () => {
    await dispatchInvoice(ctx(), sale(17));
    const first = orgId;
    orgId = await seedOrg(db(), `mark-paid-docs-other-${++slug}`);
    await dispatchInvoice(ctx(), sale(17));
    expect(await preview()).toMatchObject({ count: 1 });
    await confirm({ count: 1, total: "124.00" });
    orgId = first;
    expect(await pays()).toHaveLength(0);
  });

  it("32: with the kinds on the old invoices are not read", async () => {
    await seedInvoice(db(), orgId, { origin: "external" });
    expect(await preview()).toMatchObject({ count: 0 });
  });

  it("33: with the kinds off the documents are not read or changed", async () => {
    await dispatchInvoice(ctx(), sale(18));
    await seedInvoice(db(), orgId, { origin: "external" });
    expect(await preview(CUTOFF, [])).not.toMatchObject({ total: "124.00" });
    await confirm({ count: 1, total: "124.00" }, CUTOFF, []);
    expect(await pays()).toHaveLength(0);
    expect((await docs())[0].paidTotal).toBe("0.00");
    expect(
      (await db().select().from(invoices).where(eq(invoices.orgId, orgId)))[0]
        .status,
    ).not.toBe("sent");
  });
});
