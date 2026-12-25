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
  activities,
  contacts,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentFlags,
  documents,
  inboundDocuments,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

// A MARK stated by a person is no proof; the sync that finds the document
// with that MARK, and agrees on number, date and total, confirms it.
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
const { dispatchInvoice, isOwnCreditNote } = await import(
  `${base}/record-dispatch`
);
const { emptyCounts } = await import(`${base}/counts`);
const { findSubmittedInvoice } = await import("@/lib/documents/match");

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const BOTH = ["invoice", "credit_note"] as ("invoice" | "credit_note")[];
const MARK = "400000000000040";
const QR = "https://example.test/qr/40";
const ctx = (kinds: ("invoice" | "credit_note")[] = BOTH) => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  counts: emptyCounts(),
  documentKinds: kinds,
});
/** What the authority returns for A 40, 124.00 on 2026-03-10. */
const record = (spec: InvoiceSpec = {}) => ({
  ...invoice(MARK, {
    counterpartVat: "987654321",
    date: "2026-03-10",
    aa: "40",
    series: "A",
    ...spec,
  }),
  qrCodeUrl: QR,
});
type Own = {
  kind?: "invoice" | "credit_note";
  number?: string;
  total?: string;
  org?: string;
};
/** An invoice OpenTab issued: A 0040, 124.00, 2026-03-10. */
async function own(o: Own = {}) {
  const org = o.org ?? orgId;
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId: org, displayName: "Client SA" })
    .returning();
  const total = o.total ?? "124.00";
  const [doc] = await db()
    .insert(documents)
    .values({
      orgId: org,
      kind: o.kind ?? "invoice",
      direction: "sale",
      typeCode: o.kind === "credit_note" ? "381" : "380",
      ...(o.kind === "credit_note" ? { reason: "return" } : {}),
      origin: "manual",
      issuer: "opentab",
      status: "issued",
      number: o.number ?? "A 0040",
      contactId: contact.id,
      counterpartyName: "Client SA",
      counterpartyTaxId: "987654321",
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "recorded",
      lineNetTotal: "100.00",
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      taxInclusiveTotal: total,
      payableTotal: total,
    })
    .returning();
  return doc;
}
const attempt = (
  documentId: string,
  over: Partial<typeof submissions.$inferInsert> = {},
  org = orgId,
) =>
  db()
    .insert(submissions)
    .values({
      orgId: org,
      countryCode: "GR",
      kind: "mydata",
      documentId,
      status: STATUS.STATED,
      externalId: MARK,
      attemptCount: 1,
      ...over,
    })
    .returning();
const subs = () =>
  db().select().from(submissions).where(eq(submissions.orgId, orgId));
const history = () =>
  db().select().from(activities).where(eq(activities.orgId, orgId));
const flags = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const docs = () =>
  db().select().from(documents).where(eq(documents.orgId, orgId));

beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-confirm-${++slug}`);
});

describe("a MARK stated by a person", () => {
  it("12: is no proof for matching an invoice or a credit note", async () => {
    const inv = await own();
    await attempt(inv.id);
    expect(await findSubmittedInvoice(db(), orgId, MARK, BOTH)).toBeNull();
    const cn = await own({ kind: "credit_note", number: "A 0041" });
    await attempt(cn.id, { externalId: "400000000000041" });
    expect(await isOwnCreditNote(orgId, "400000000000041")).toBe(false);
    await db().update(submissions).set({ status: STATUS.CONFIRMED });
    expect(await findSubmittedInvoice(db(), orgId, MARK, BOTH)).toBe(inv.id);
    expect(await isOwnCreditNote(orgId, "400000000000041")).toBe(true);
  });

  it("13: becomes CONFIRMED with the QR address and one history entry", async () => {
    const inv = await own();
    await attempt(inv.id);
    await dispatchInvoice(ctx(), record());
    expect((await subs())[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      qrUrl: QR,
    });
    const [row] = await db().select().from(inboundDocuments);
    expect(row.documentId).toBe(inv.id);
    expect(await docs()).toHaveLength(1);
    const h = await history();
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ entityId: inv.id, isSystem: true });
  });

  it("14: a repeat adds no second entry", async () => {
    await attempt((await own()).id);
    await dispatchInvoice(ctx(), record());
    await dispatchInvoice(ctx(), record());
    expect(await history()).toHaveLength(1);
  });

  it.each([
    ["number", { aa: "41" }],
    ["date", { date: "2026-03-11" }],
    ["total", { lines: [{ net: "100.00", vat: "13.00", cat: "2" }] }],
  ])(
    "15: another %s: stays stated, a card, nothing built",
    async (_n, spec) => {
      await attempt((await own()).id);
      await dispatchInvoice(ctx(), record(spec));
      expect((await subs())[0]).toMatchObject({ status: STATUS.STATED });
      expect(await flags()).toHaveLength(1);
      expect(await docs()).toHaveLength(1);
      expect(await history()).toHaveLength(0);
    },
  );

  it("16: an own send with no clear answer, found by number, is confirmed", async () => {
    const inv = await own();
    await attempt(inv.id, {
      status: STATUS.FAILED,
      externalId: null,
      errorCode: null,
    });
    await dispatchInvoice(ctx(), record());
    expect((await subs())[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      qrUrl: QR,
    });
  });

  it("16b: a refused send (a clear answer) is not confirmed by number", async () => {
    const inv = await own();
    await attempt(inv.id, {
      status: STATUS.FAILED,
      externalId: null,
      errorCode: "rejected",
      attemptCount: 1,
      responseJson: { error: "no" },
    });
    await dispatchInvoice(ctx(), record());
    expect((await subs())[0].status).toBe(STATUS.FAILED);
  });

  it("17: two candidates: nothing is confirmed", async () => {
    for (const number of ["A 0040", "A-40"]) {
      const d = await own({ number });
      await attempt(d.id, {
        status: STATUS.FAILED,
        externalId: null,
        errorCode: null,
      });
    }
    await dispatchInvoice(ctx(), record());
    expect((await subs()).map((s) => s.status)).toEqual([
      STATUS.FAILED,
      STATUS.FAILED,
    ]);
  });

  it("18: another organisation's document is never touched", async () => {
    const other = await seedOrg(db(), `sale-confirm-other-${++slug}`);
    const d = await own({ org: other });
    await attempt(d.id, {}, other);
    await dispatchInvoice(ctx(), record());
    const [theirs] = await db()
      .select()
      .from(submissions)
      .where(eq(submissions.orgId, other));
    expect(theirs.status).toBe(STATUS.STATED);
  });

  it("19: a stated credit note is confirmed the same way", async () => {
    const cn = await own({ kind: "credit_note" });
    await attempt(cn.id);
    await dispatchInvoice(ctx(), record({ type: "5.1" }));
    expect((await subs())[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      qrUrl: QR,
    });
  });

  it("20: with the kinds off nothing changes", async () => {
    await attempt((await own()).id);
    await dispatchInvoice(ctx([]), record());
    expect((await subs())[0].status).toBe(STATUS.STATED);
  });
});
