import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documents,
  fiscalPeriods,
  inboundDocuments,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

// A cancellation at the source changes documents issued elsewhere: payments
// void first, then the document. Own documents and shared payments get a card.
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
// One test makes the cancel of a chosen document throw.
const failing = vi.hoisted(() => ({ documentId: null as string | null }));
vi.mock(
  "../lib/country/providers/gr/integrations/mydata/inbound/cancel-sale-document",
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import("../lib/country/providers/gr/integrations/mydata/inbound/cancel-sale-document")
      >();
    return {
      ...real,
      cancelSaleDocument: (tx: never, org: string, id: string) => {
        if (id === failing.documentId) throw new Error("boom");
        return real.cancelSaleDocument(tx, org, id);
      },
    };
  },
);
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

const { linkWaitingCredits } = await import(`${base}/repair`);
const { emptyCounts } = await import(`${base}/counts`);
const { recordPayment } = await import("@/lib/books");

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const BOTH = ["invoice", "credit_note"] as ("invoice" | "credit_note")[];
const ctx = () => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  counts: emptyCounts(),
  documentKinds: BOTH,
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
const flags = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const cancelled = (n: number, spec: InvoiceSpec = {}) =>
  sale(n, { ...spec, cancelledByMark: "500000000000001" });
const pay = (docId: string, amount: string, paidOn = "2026-03-12") =>
  recordPayment(db(), {
    orgId,
    direction: "in",
    paidOn,
    amount,
    currencyCode: "EUR",
    allocations: [{ documentId: docId, amount }],
  });
const close = (startsOn: string, endsOn: string) =>
  db()
    .insert(fiscalPeriods)
    .values({ orgId, startsOn, endsOn, closedAt: new Date() });
const reopen = () =>
  db().delete(fiscalPeriods).where(eq(fiscalPeriods.orgId, orgId));

// The switch is on: the readers of the sync read `document` too.
const readKinds = (await import("@/lib/documents/read-kinds"))
  .DOCUMENT_READ_KINDS as ("invoice" | "credit_note")[];
beforeAll(async () => {
  readKinds.push("invoice", "credit_note");
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  readKinds.length = 0;
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-cancel-${++slug}`);
});

describe("a sale issued elsewhere that was cancelled at the source", () => {
  it("1: an unpaid invoice is voided", async () => {
    await dispatchInvoice(ctx(), sale(1));
    await dispatchInvoice(ctx(), cancelled(1));
    expect((await docs())[0]).toMatchObject({ status: "void" });
    expect(await flags()).toHaveLength(0);
  });

  it("2: its payment is voided first, so paid is 0", async () => {
    await dispatchInvoice(ctx(), sale(2));
    await pay((await docs())[0].id, "50.00");
    await dispatchInvoice(ctx(), cancelled(2));
    expect((await docs())[0]).toMatchObject({
      status: "void",
      paidTotal: "0.00",
    });
    expect((await pays())[0].voidedAt).not.toBeNull();
  });

  it("3: two payments are both voided", async () => {
    await dispatchInvoice(ctx(), sale(3));
    const id = (await docs())[0].id;
    await pay(id, "50.00");
    await pay(id, "20.00");
    await dispatchInvoice(ctx(), cancelled(3));
    expect((await docs())[0]).toMatchObject({ status: "void" });
    expect((await pays()).every((p) => p.voidedAt !== null)).toBe(true);
  });

  it("4: a repeat changes nothing", async () => {
    await dispatchInvoice(ctx(), sale(4));
    await pay((await docs())[0].id, "50.00");
    await dispatchInvoice(ctx(), cancelled(4));
    const [first] = await docs();
    await dispatchInvoice(ctx(), cancelled(4));
    const [second] = await docs();
    expect(second.updatedAt).toEqual(first.updatedAt);
    expect(await flags()).toHaveLength(0);
  });

  it("5: a payment that also pays another document: nothing changes, a card", async () => {
    await dispatchInvoice(ctx(), sale(5));
    await dispatchInvoice(ctx(), sale(6));
    const [a, b] = await docs();
    await recordPayment(db(), {
      orgId,
      direction: "in",
      paidOn: "2026-03-12",
      amount: "248.00",
      currencyCode: "EUR",
      allocations: [
        { documentId: a.id, amount: "124.00" },
        { documentId: b.id, amount: "124.00" },
      ],
    });
    await dispatchInvoice(ctx(), cancelled(5));
    const after = await docs();
    expect(after.map((d) => d.status)).toEqual(["issued", "issued"]);
    expect((await pays())[0].voidedAt).toBeNull();
    expect(await flags()).toMatchObject([{ kind: "cancelled_in_source" }]);
  });

  it("6: a closed period on the document date: nothing changes", async () => {
    await dispatchInvoice(ctx(), sale(7));
    await close("2026-03-01", "2026-03-31");
    await dispatchInvoice(ctx(), cancelled(7));
    expect((await docs())[0].status).toBe("issued");
  });

  it("7: a closed period on the payment date: nothing changes", async () => {
    await dispatchInvoice(ctx(), sale(8));
    await pay((await docs())[0].id, "50.00", "2026-04-02");
    await close("2026-04-01", "2026-04-30");
    await dispatchInvoice(ctx(), cancelled(8));
    expect((await docs())[0]).toMatchObject({
      status: "issued",
      paidTotal: "50.00",
    });
    expect((await pays())[0].voidedAt).toBeNull();
  });

  it("36: a waiting cancellation is applied once the period is open", async () => {
    await dispatchInvoice(ctx(), sale(9));
    await close("2026-03-01", "2026-03-31");
    await dispatchInvoice(ctx(), cancelled(9));
    await linkWaitingCredits(orgId);
    expect((await docs())[0].status).toBe("issued");
    await reopen();
    await linkWaitingCredits(orgId);
    expect((await docs())[0].status).toBe("void");
  });

  it("8: a cancelled credit note is voided and frees the invoice", async () => {
    await dispatchInvoice(ctx(), sale(10));
    await dispatchInvoice(
      ctx(),
      sale(11, { type: "5.1", correlated: [sale(10).mark] }),
    );
    const { openBalanceSql } = await import("@/lib/books");
    const open = async () =>
      (
        await db()
          .select({ o: openBalanceSql("document") })
          .from(documents)
          .where(and(eq(documents.orgId, orgId), eq(documents.kind, "invoice")))
      )[0].o;
    expect(Number(await open())).toBe(0);
    await dispatchInvoice(
      ctx(),
      cancelled(11, { type: "5.1", correlated: [sale(10).mark] }),
    );
    const credit = (await docs()).find((d) => d.kind === "credit_note")!;
    expect(credit.status).toBe("void");
    expect(Number(await open())).toBe(124);
  });

  it("9: another organisation's document is not touched", async () => {
    await dispatchInvoice(ctx(), sale(12));
    const first = orgId;
    orgId = await seedOrg(db(), `sale-cancel-other-${++slug}`);
    await dispatchInvoice(ctx(), sale(12));
    await dispatchInvoice(ctx(), cancelled(12));
    expect((await docs())[0].status).toBe("void");
    orgId = first;
    expect((await docs())[0].status).toBe("issued");
  });

  it("10: our own document gets a card and is never changed", async () => {
    await dispatchInvoice(ctx(), sale(13));
    await db()
      .update(documents)
      .set({ issuer: "opentab", origin: "manual", integration: null })
      .where(eq(documents.orgId, orgId));
    await dispatchInvoice(ctx(), cancelled(13));
    expect((await docs())[0].status).toBe("issued");
    expect(await flags()).toMatchObject([{ kind: "cancelled_in_source" }]);
  });

  it("44: a cancellation that waits for a closed period gives a card, the document stays", async () => {
    await dispatchInvoice(ctx(), sale(20));
    await close("2026-03-01", "2026-03-31");
    await dispatchInvoice(ctx(), cancelled(20));
    await dispatchInvoice(ctx(), cancelled(20));
    expect((await docs())[0].status).toBe("issued");
    expect(await flags()).toMatchObject([
      {
        kind: "cancelled_in_source",
        status: "open",
        detailJson: { waiting: "period_closed" },
      },
    ]);
  });

  it("45: the retry voids it when the period opens and closes the card", async () => {
    await dispatchInvoice(ctx(), sale(21));
    await close("2026-03-01", "2026-03-31");
    await dispatchInvoice(ctx(), cancelled(21));
    await linkWaitingCredits(orgId);
    expect((await docs())[0].status).toBe("issued");
    expect(await flags()).toMatchObject([{ status: "open" }]);
    await reopen();
    await linkWaitingCredits(orgId);
    expect((await docs())[0].status).toBe("void");
    expect(await flags()).toMatchObject([{ status: "resolved" }]);
  });

  it("45b: a card a person must decide is never closed by the retry", async () => {
    await dispatchInvoice(ctx(), sale(22));
    await db()
      .update(documents)
      .set({ issuer: "opentab", origin: "manual", integration: null });
    await dispatchInvoice(ctx(), cancelled(22));
    await linkWaitingCredits(orgId);
    expect(await flags()).toMatchObject([{ status: "open" }]);
  });

  it("50: a payment with a rest that no document takes is left to a person", async () => {
    await dispatchInvoice(ctx(), sale(23));
    const [d] = await docs();
    const [p] = await db()
      .insert(payments)
      .values({
        orgId,
        direction: "in",
        paidOn: "2026-03-12",
        amount: "500.00",
        currencyCode: "EUR",
        exchangeRate: "1",
      })
      .returning();
    await db()
      .insert(paymentAllocations)
      .values({ orgId, paymentId: p.id, documentId: d.id, amount: "124.00" });
    await dispatchInvoice(ctx(), cancelled(23));
    expect((await docs())[0].status).toBe("issued");
    expect((await pays())[0].voidedAt).toBeNull();
    expect(await flags()).toMatchObject([{ kind: "cancelled_in_source" }]);
  });

  it("51: one cancellation that throws does not stop the rows behind it", async () => {
    await dispatchInvoice(ctx(), sale(24));
    await dispatchInvoice(ctx(), sale(25));
    await close("2026-03-01", "2026-03-31");
    await dispatchInvoice(ctx(), cancelled(24));
    await dispatchInvoice(ctx(), cancelled(25));
    await reopen();
    const [first] = await docs();
    failing.documentId = first.id;
    try {
      await linkWaitingCredits(orgId);
    } finally {
      failing.documentId = null;
    }
    const after = await docs();
    expect(after.find((d) => d.id === first.id)!.status).toBe("issued");
    expect(after.find((d) => d.id !== first.id)!.status).toBe("void");
  });

  it("52: a payment voided earlier does not stop the cancellation", async () => {
    await dispatchInvoice(ctx(), sale(26));
    const id = (await docs())[0].id;
    const { voidPayment } = await import("@/lib/books");
    const earlier = await pay(id, "30.00");
    await voidPayment(db(), { orgId, paymentId: earlier.paymentId });
    await pay(id, "20.00");
    await dispatchInvoice(ctx(), cancelled(26));
    expect((await docs())[0].status).toBe("void");
    expect((await pays()).every((p) => p.voidedAt !== null)).toBe(true);
  });

  it("53: a card that a person must decide keeps the retry away from the document", async () => {
    await dispatchInvoice(ctx(), sale(27));
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    await db()
      .update(inboundDocuments)
      .set({ rawPayloadJson: { cancelledByMark: "500000000000001" } })
      .where(eq(inboundDocuments.id, row.id));
    await db().insert(documentFlags).values({
      orgId,
      kind: "cancelled_in_source",
      inboundDocumentId: row.id,
      documentId: row.documentId,
    });
    await linkWaitingCredits(orgId);
    expect((await docs())[0].status).toBe("issued");
    expect(await flags()).toMatchObject([{ status: "open" }]);
  });
});
