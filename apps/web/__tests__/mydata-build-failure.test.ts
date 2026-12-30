import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import elMessages from "../messages/el.json";
import enMessages from "../messages/en.json";
import esMessages from "../messages/es.json";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  fiscalPeriods,
  INBOUND_BUILD_FAILURE_CODES,
  inboundDocuments,
  organisations,
} from "@opentab/db/schema";
import { saleRow, seedOrg } from "./helpers/documents-fixtures";
import { closePeriod } from "./books/writer-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// A failed build keeps its code on the stored row; the inbox card says why.
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
vi.mock("@/lib/documents/read-kinds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: ["invoice", "credit_note"],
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
const { processPage } = await import(`${base}/page-processor`);
const { noteSourceFailure } = await import(`${base}/record-dispatch`);
const { BuildError } = await import(`${base}/received-builder`);
const { completeUnfinished } = await import(`${base}/repair`);
const { emptyCounts } = await import(`${base}/counts`);
const { emptyCursor } = await import(`${base}/cursor`);
const { describeExceptions } =
  await import("@/lib/documents/describe-exceptions");
const { ignoreStillUnmatched } = await import("@/lib/documents/ignore-row");

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const MARK = "400000000000001";
const ctx = (org = orgId) => ({
  orgId: org,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  counts: emptyCounts(),
});
const sale = (spec: InvoiceSpec = {}) =>
  invoice(MARK, {
    counterpartVat: "987654321",
    date: "2026-03-10",
    aa: "1",
    series: "A",
    ...spec,
  });
const cursor = () => emptyCursor("2026-01-01", "production", "acct");
const runPage = (spec: InvoiceSpec = {}) =>
  processPage(ctx(), page([sale(spec)]), cursor());
const repair = () =>
  completeUnfinished(orgId, cursor(), emptyCounts(), "transmitted");
const rowOf = async (org = orgId) =>
  (
    await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, org))
  )[0];
const reasonOf = async (org: string, id: string) => {
  const [view] = await describeExceptions(org, [
    { id, inboundDocumentId: id, expenseId: null, invoiceId: null },
  ] as unknown as Parameters<typeof describeExceptions>[1]);
  return view.draftBlockedBy;
};

type Messages = Record<string, unknown>;
const MESSAGES = { en: enMessages, el: elMessages, es: esMessages };
const notDraftable = (locale: string) =>
  MESSAGES[locale as keyof typeof MESSAGES].documents.notDraftable as Messages;

beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `build-failure-${++slug}`);
});

// One real failing build per code, to the reason the card shows.
const CASES: [string, string, () => Promise<InvoiceSpec>][] = [
  [
    "period_closed",
    "build_period_closed",
    async () => {
      await closePeriod(db(), orgId, "2026-03-01", "2026-03-31");
      return {};
    },
  ],
  [
    "kept_back_exceeds_total",
    "build_kept_back",
    async () => ({ summary: { totalWithheldAmount: "124.01" } }),
  ],
  [
    "currency_not_eur",
    "credit_currency",
    async () => ({ type: "5.1", currency: "USD" }),
  ],
  [
    "org_currency_not_eur",
    "build_org_currency",
    async () => {
      await db()
        .update(organisations)
        .set({ defaultCurrency: "USD" })
        .where(eq(organisations.id, orgId));
      return {};
    },
  ],
  ["totals_mismatch", "build_totals", async () => ({ vat: "30.00" })],
];

describe("the code of a failed build reaches the card", () => {
  it.each(CASES)("%s", async (code, reason, setup) => {
    const spec = await setup();
    await runPage(spec);
    const row = await rowOf();
    expect(row.buildFailure).toBe(code);
    expect(row.documentId).toBeNull();
    expect(await reasonOf(orgId, row.id)).toBe(reason);
  });

  it("a row the repair run fails again gets the code too", async () => {
    await db()
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, orgId));
    await runPage();
    const row = await rowOf();
    await db()
      .update(inboundDocuments)
      .set({ buildFailure: null })
      .where(eq(inboundDocuments.id, row.id));
    await repair();
    expect((await rowOf()).buildFailure).toBe("org_currency_not_eur");
  });

  it("number_conflict: a conflict the builder raises reaches the card", async () => {
    await runPage({ currency: "USD" });
    const row = await rowOf();
    await noteSourceFailure(
      orgId,
      row.source,
      row.externalRef as string,
      new BuildError("number_conflict"),
    );
    const noted = await rowOf();
    expect(noted.buildFailure).toBe("number_conflict");
    expect(await reasonOf(orgId, noted.id)).toBe("build_number_conflict");
  });

  it("the code is cleared when a later run builds the document", async () => {
    await closePeriod(db(), orgId, "2026-03-01", "2026-03-31");
    await runPage();
    expect((await rowOf()).buildFailure).toBe("period_closed");
    await db()
      .delete(fiscalPeriods)
      .where(
        and(
          eq(fiscalPeriods.orgId, orgId),
          eq(fiscalPeriods.startsOn, "2026-03-01"),
        ),
      );
    await repair();
    const row = await rowOf();
    expect(row.documentId).not.toBeNull();
    expect(row.buildFailure).toBeNull();
  });

  it("the code is cleared when the row is ignored", async () => {
    await runPage({ type: "5.1", currency: "USD" });
    const row = await rowOf();
    expect(row.buildFailure).toBe("currency_not_eur");
    await ignoreStillUnmatched(db(), orgId, row.id, "test");
    expect((await rowOf()).buildFailure).toBeNull();
  });

  it("another organisation's row is untouched", async () => {
    const other = await seedOrg(db(), `build-failure-other-${slug}`);
    await saleRow(db(), other, { externalRef: MARK });
    await runPage({ type: "5.1", currency: "USD" });
    const [theirs] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, other));
    expect(theirs.buildFailure).toBeNull();
    expect((await rowOf()).buildFailure).toBe("currency_not_eur");
  });
});

describe("every code has a card text in en, el and es", () => {
  it.each(INBOUND_BUILD_FAILURE_CODES)("%s", async (code) => {
    const row = await saleRow(db(), orgId, { buildFailure: code });
    const reason = await reasonOf(orgId, row.id);
    expect(reason).toMatch(/^build_/);
    for (const locale of ["en", "el", "es"]) {
      expect(notDraftable(locale)[reason as string]).toEqual(
        expect.stringMatching(/\S{3}/),
      );
    }
  });

  it("no code, or another code, keeps the general text", async () => {
    const row = await saleRow(db(), orgId);
    expect(await reasonOf(orgId, row.id)).toBe("issued");
  });

  it("a credit note keeps its own text for the same cause", async () => {
    const row = await saleRow(db(), orgId, {
      kind: "credit_note",
      buildFailure: "totals_mismatch",
    });
    expect(await reasonOf(orgId, row.id)).toBe("credit_totals");
  });
});
