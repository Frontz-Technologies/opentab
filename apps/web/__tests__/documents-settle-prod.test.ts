import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  countryIntegrationSubmissions,
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  inboxItems,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import {
  readFor,
  seedOrg,
  sourceRecord,
  storedRow,
  seedInvoice as seedSaleInvoice,
} from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";

import {
  purchaseFiles,
  purchaseLines,
  purchasesOf,
  seedBill,
} from "./helpers/purchase-view";
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    undefined,
    {
      getFile: vi.fn(),
      deleteStoredFile: vi.fn(),
    },
  ),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/inbox/source-sale", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/inbox/source-sale")>();
  return { ...actual, writeSourceSale: vi.fn(actual.writeSourceSale) };
});
// The real builder, watched: the sync and the repair must prepare through it.
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/received-builder",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/country/providers/gr/integrations/mydata/inbound/received-builder")
      >();
    return { ...actual, prepareReceived: vi.fn(actual.prepareReceived) };
  },
);

import { writeSourceSale } from "@/lib/inbox/source-sale";
import { draftKeyFor, stageSourceFile, type ReadRecord } from "@/lib/inbox";
import {
  completeSourceRecord,
  ingestSourceRecord,
  leaveUnsettled,
  refreshStoredRow,
  resumeSourceRecord,
} from "./helpers/ingest";
import { orgScope } from "./helpers/org-scope";

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${base}/record-dispatch`);
const { records } = await import("./helpers/sync");
const { completeUnfinished } = await import(`${base}/repair`);
const { emptyCounts } = await import(`${base}/counts`);
const { emptyCursor } = await import(`${base}/cursor`);
const { toSourceRecord } = await import(`${base}/mapper`);
const received = await import(`${base}/received-builder`);
const prepareReceived = vi.mocked(received.prepareReceived);

const sha32 = (input: string) =>
  createHash("sha256").update(input).digest("hex").slice(0, 32);

describe("settling a stored purchase row, production paths", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const newOrg = () => seedOrg(db(), `prod-${(n += 1)}-${randomUUID()}`);
  const mark = () => `4000000${String((n += 1)).padStart(8, "0")}`;
  const ctx = (orgId: string) => ({
    orgId,
    direction: "received" as const,
    startDate: "2026-01-01",
    dryRun: false,
    records: records(orgId),
    tried: new Set<string>(),
    counts: emptyCounts(),
  });
  const cursor = () => emptyCursor("2026-01-01", "production", "acct");
  const rowsOf = (orgId: string) =>
    db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
  const expensesOf = (orgId: string) => purchasesOf(db(), orgId);
  const flagsOf = (orgId: string) =>
    db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
  const rowOf = async (orgId: string, ref: string) =>
    (await rowsOf(orgId)).find((r) => r.externalRef === ref) as InboxItem;

  const mailBuffer = Buffer.from("%PDF-1.7 the supplier bill");
  async function mail(orgId: string, read: ReadRecord) {
    const sha = createHash("sha256")
      .update(`${orgId}-${(n += 1)}`)
      .digest("hex");
    const staged = await stageSourceFile(orgScope(db(), orgId), orgId, {
      buffer: mailBuffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-${orgId}#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    const out = await completeSourceRecord(orgId, staged.inboxItemId, read);
    return { id: staged.inboxItemId, out };
  }
  const readOf = (over: Partial<ReadRecord> = {}): ReadRecord => ({
    kind: "invoice",
    amount: "124.00",
    currency: "EUR",
    issueDate: "2026-03-10",
    documentNumber: "A 0001",
    counterpartyName: "Supplier SA",
    counterpartyTaxId: "123456789",
    ...over,
  });
  /** A 50.00 supplier credit note of the default issuer, number A 0002. */
  const creditSpec = { type: "5.1", lines: [{ net: "40.32", vat: "9.68" }] };

  it("P-1 a mail record with no options is drafted under its own key, once", async () => {
    const orgId = await newOrg();
    const record = sourceRecord({
      source: "mailbox",
      externalRef: `mail-p1#${n}`,
    });
    const first = await ingestSourceRecord(orgId, record);
    const again = await ingestSourceRecord(orgId, record);
    expect(first.kind).toBe("created");
    expect(again.kind).toBe("duplicate");
    const [expense] = await expensesOf(orgId);
    expect(expense.importIdempotencyKey).toBe(
      `src:mailbox:${sha32(record.externalRef)}`,
    );
    expect(await expensesOf(orgId)).toHaveLength(1);
  });

  it("P-2 a received invoice with two VAT groups books one expense under the UID key", async () => {
    const orgId = await newOrg();
    const c = ctx(orgId);
    const doc = {
      ...invoice(mark(), {
        lines: [
          { net: "100.00", vat: "24.00", cat: "1" },
          { net: "50.00", vat: "6.50", cat: "2" },
        ],
      }),
      uid: "UID-P2",
    };
    await dispatchInvoice(c, doc);
    const [expense] = await expensesOf(orgId);
    expect(await expensesOf(orgId)).toHaveLength(1);
    expect(expense.total).toBe("180.50");
    expect(expense.taxAmount).toBe("30.50");
    expect(expense.integration).toBe("mydata");
    expect(expense.importIdempotencyKey).toBe(
      `src:mydata_received:${sha32("UID-P2")}`,
    );
    expect(await purchaseLines(db(), expense.id)).toMatchObject([
      { netAmount: "100.00", taxRate: "24.00", taxAmount: "24.00" },
      { netAmount: "50.00", taxRate: "13.00", taxAmount: "6.50" },
    ]);
    expect(await flagsOf(orgId)).toHaveLength(0);
    expect(c.counts.created).toBe(1);
  });

  it("P-3 a second MARK of one UID links; a summary that does not add up gets its card on both", async () => {
    const equal = await newOrg();
    const c = ctx(equal);
    await dispatchInvoice(c, { ...invoice(mark()), uid: "UID-P3" });
    await dispatchInvoice(c, { ...invoice(mark()), uid: "UID-P3" });
    expect(c.counts.created).toBe(1);
    expect(c.counts.linked).toBe(1);
    expect(await expensesOf(equal)).toHaveLength(1);
    const rows = await rowsOf(equal);
    expect(rows.map((r) => r.status)).toEqual([
      INBOX_ITEM_STATUS.MATCHED,
      INBOX_ITEM_STATUS.MATCHED,
    ]);
    expect(rows.map((r) => r.linkMethod).sort()).toEqual([
      INBOX_ITEM_LINK_METHOD.NEW,
      INBOX_ITEM_LINK_METHOD.UID,
    ]);

    // The gross is 130.00 but the lines add up to 124.00: the expense books the lines.
    const odd = await newOrg();
    const o = ctx(odd);
    const spec = { gross: "130.00" };
    await dispatchInvoice(o, { ...invoice(mark(), spec), uid: "UID-P3B" });
    expect(await flagsOf(odd)).toHaveLength(1);
    await dispatchInvoice(o, { ...invoice(mark(), spec), uid: "UID-P3B" });
    expect(await expensesOf(odd)).toHaveLength(1);
    expect(await flagsOf(odd)).toHaveLength(2);
    const unmatched = (await rowsOf(odd)).filter(
      (r) => r.status === INBOX_ITEM_STATUS.UNMATCHED,
    );
    expect(unmatched).toHaveLength(1);
  });

  it("P-4 a second MARK with another amount is flagged and repair leaves it alone", async () => {
    const orgId = await newOrg();
    const c = ctx(orgId);
    await dispatchInvoice(c, { ...invoice(mark()), uid: "UID-P4" });
    const second = mark();
    await dispatchInvoice(c, {
      ...invoice(second, { lines: [{ net: "200.00", vat: "48.00" }] }),
      uid: "UID-P4",
    });
    expect(await expensesOf(orgId)).toHaveLength(1);
    const flags = await flagsOf(orgId);
    expect(flags).toHaveLength(1);
    expect(flags[0].kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect((await rowOf(orgId, second)).status).toBe(
      INBOX_ITEM_STATUS.UNMATCHED,
    );
    await completeUnfinished(records(orgId), orgId, cursor(), emptyCounts());
    expect(await expensesOf(orgId)).toHaveLength(1);
    expect(await flagsOf(orgId)).toHaveLength(1);
  });

  it("P-5 repair books a row without a flag through prepareReceived and counts a broken payload as failed", async () => {
    const orgId = await newOrg();
    const broken = mark();
    const good = mark();
    for (const doc of [
      { ...invoice(broken, { net: "999.00" }), uid: "UID-P5A" },
      { ...invoice(good), uid: "UID-P5B" },
    ]) {
      const stored = await ingestSourceRecord(
        orgId,
        toSourceRecord(doc, "received"),
        { manualOnly: true },
      );
      await leaveUnsettled(orgId, stored.inboxItemId);
    }
    prepareReceived.mockClear();
    const counts = emptyCounts();
    await completeUnfinished(records(orgId), orgId, cursor(), counts);
    expect(prepareReceived).toHaveBeenCalledTimes(2);
    expect(counts.failed.map((f: { mark: string | null }) => f.mark)).toEqual([
      broken,
    ]);
    expect(counts.created).toBe(1);
    const [expense] = await expensesOf(orgId);
    expect(expense.importIdempotencyKey).toBe(
      `src:mydata_received:${sha32("UID-P5B")}`,
    );
    expect((await rowOf(orgId, good)).documentId).toBe(expense.id);
  });

  it("P-6 refresh settles an unlinked row again, once", async () => {
    const orgId = await newOrg();
    const ref = mark();
    const doc = { ...invoice(ref), uid: "UID-P6" };
    await ingestSourceRecord(orgId, toSourceRecord(doc, "received"), {
      manualOnly: true,
    });
    const stored = await rowOf(orgId, ref);
    await leaveUnsettled(orgId, stored.id);
    await db().insert(documentFlags).values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      inboxItemId: stored.id,
    });
    const changed = { ...toSourceRecord(doc, "received"), amount: "130.00" };
    const prepare = vi.fn(async () =>
      readFor(dbHolder.current, orgId, "130.00", "24.00", { trusted: true }),
    );
    const out = await refreshStoredRow(orgId, stored.id, changed, { prepare });
    expect(out?.kind).toBe("created");
    expect(prepare).toHaveBeenCalledTimes(1);
    const refreshed = await rowOf(orgId, ref);
    const [expense] = await expensesOf(orgId);
    expect(expense.importIdempotencyKey).toBe(draftKeyFor(refreshed));
    expect(await flagsOf(orgId)).toHaveLength(0);

    prepare.mockClear();
    expect(
      await refreshStoredRow(orgId, stored.id, changed, { prepare }),
    ).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    expect(await expensesOf(orgId)).toHaveLength(1);
  });

  it("P-6 refresh links an unlinked row to the booked UID sibling, and stores a linked row's new figures", async () => {
    const orgId = await newOrg();
    const c = ctx(orgId);
    const first = { ...invoice(mark()), uid: "UID-P6B" };
    await dispatchInvoice(c, first);
    const ref = mark();
    const sibling = { ...invoice(ref), uid: "UID-P6B" };
    await ingestSourceRecord(orgId, toSourceRecord(sibling, "received"), {
      manualOnly: true,
    });
    // A manual-only store of a UID sibling links already: park it unlinked.
    const stored = await rowOf(orgId, ref);
    await db()
      .update(inboxItems)
      .set({
        status: INBOX_ITEM_STATUS.UNMATCHED,
        documentId: null,
        linkMethod: null,
      })
      .where(eq(inboxItems.id, stored.id));
    const changed = {
      ...toSourceRecord(sibling, "received"),
      amount: "124.01",
    };
    const prepare = vi.fn(async () =>
      readFor(dbHolder.current, orgId, "124.00", "24.00"),
    );
    const out = await refreshStoredRow(orgId, stored.id, changed, { prepare });
    expect(out?.kind === "linked" || out?.kind === "flagged").toBe(true);
    expect(await expensesOf(orgId)).toHaveLength(1);
    expect(prepare).not.toHaveBeenCalled();

    const linkedRef = (await rowsOf(orgId)).find(
      (r) => r.status === INBOX_ITEM_STATUS.MATCHED,
    ) as InboxItem;
    await refreshStoredRow(
      orgId,
      linkedRef.id,
      {
        ...toSourceRecord(first, "received"),
        amount: "999.00",
      },
      { prepare },
    );
    expect((await rowOf(orgId, linkedRef.externalRef!)).amount).toBe("999.00");
    expect(await expensesOf(orgId)).toHaveLength(1);
  });

  it("P-7 a supplier credit note and its mailed copy are one expense, in both orders", async () => {
    // (a) the tax office first, then the mail
    const first = await newOrg();
    const c = ctx(first);
    await dispatchInvoice(c, invoice("400000000000002", creditSpec));
    const [credit] = await expensesOf(first);
    expect(credit.total).toBe("-50.00");
    const a = await mail(
      first,
      readOf({
        kind: "credit_note",
        amount: "50.00",
        documentNumber: "A 0002",
      }),
    );
    expect(a.out.kind).toBe("linked");
    expect(await expensesOf(first)).toHaveLength(1);
    const mailRow = (await rowsOf(first)).find((r) => r.id === a.id);
    expect(mailRow?.documentId).toBe(credit.id);
    expect(await purchaseFiles(db(), credit.id)).toHaveLength(1);

    // (b) the mail first (it waits), then the tax office
    const second = await newOrg();
    const b = await mail(
      second,
      readOf({
        kind: "credit_note",
        amount: "50.00",
        documentNumber: "A 0002",
      }),
    );
    expect(b.out.kind).toBe("unmatched");
    await dispatchInvoice(ctx(second), invoice("400000000000002", creditSpec));
    expect(await expensesOf(second)).toHaveLength(1);
    const rows = await rowsOf(second);
    expect(rows.every((r) => r.documentId !== null)).toBe(true);
    expect(rows.find((r) => r.id === b.id)?.linkMethod).toBe(
      INBOX_ITEM_LINK_METHOD.NEW,
    );

    // an invoice, mailed and synced
    const third = await newOrg();
    await mail(third, readOf());
    await dispatchInvoice(
      ctx(third),
      invoice("400000000000001", { series: "A", aa: "0001" }),
    );
    expect(await expensesOf(third)).toHaveLength(1);
  });

  it("P-8 resume with no options: a mail purchase is drafted, a mail credit note stays unmatched", async () => {
    const orgId = await newOrg();
    const purchase = await storedRow(db(), orgId, {
      source: "mailbox",
      externalRef: `mail-p8a#${n}`,
      bookedVat: null,
    });
    const credit = await storedRow(db(), orgId, {
      source: "mailbox",
      kind: "supplier_credit",
      externalRef: `mail-p8b#${n}`,
      documentNumber: "CN 1",
      documentNumberNormalized: "CN1",
      amount: "50.00",
      bookedVat: "9.68",
    });
    const a = await resumeSourceRecord(orgId, purchase.id);
    const b = await resumeSourceRecord(orgId, credit.id);
    expect(a?.kind).toBe("created");
    expect(b?.kind).toBe("unmatched");
    expect(await expensesOf(orgId)).toHaveLength(1);
  });

  it("P-9 a cancelled invoice that meets a waiting mail copy is ignored and creates nothing", async () => {
    const orgId = await newOrg();
    await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mailbox",
        externalRef: `mail-p9#${n}`,
        counterpartyTaxId: "123456789",
        documentNumber: "A 0001",
      }),
      { manualOnly: true },
    );
    const c = ctx(orgId);
    await dispatchInvoice(
      c,
      invoice("400000000000001", {
        series: "A",
        aa: "0001",
        cancelledByMark: "400000000000099",
      }),
    );
    expect(c.counts.ignored.cancelled_in_source).toBe(1);
    expect(await expensesOf(orgId)).toHaveLength(0);
    const rows = await rowsOf(orgId);
    expect(rows.find((r) => r.source === "mailbox")?.status).toBe(
      INBOX_ITEM_STATUS.UNMATCHED,
    );
  });

  it("P-10 manual-only rows are stored; an equal expense still links", async () => {
    const orgId = await newOrg();
    const lone = await ingestSourceRecord(
      orgId,
      sourceRecord({ documentNumber: "MAN 1", amount: "50.00" }),
      { manualOnly: true },
    );
    expect(lone.kind).toBe("unmatched");
    const typed = await seedBill(db(), orgId, {
      supplierInvoiceNumber: "MAN 2",
      contactVatNumber: "555555555",
      total: "-50.00",
      subtotal: "-50.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    const credit = await ingestSourceRecord(
      orgId,
      sourceRecord({
        kind: "credit_note",
        counterpartyTaxId: "555555555",
        documentNumber: "MAN 2",
        amount: "50.00",
      }),
      { manualOnly: true },
    );
    expect(credit).toMatchObject({ kind: "linked", documentId: typed.id });
  });

  it("P-11 a sale is unchanged: linked to its invoice, built, or a review card", async () => {
    const orgId = await newOrg();
    const sale = sourceRecord({
      source: "mydata_transmitted",
      direction: "sale",
      externalRef: "400000000000777",
      counterpartyTaxId: "987654321",
    });
    const readSale = vi.fn(() => ({}) as never);
    vi.mocked(writeSourceSale).mockResolvedValueOnce({
      documentId: randomUUID(),
    });
    const built = await ingestSourceRecord(orgId, sale, { readSale });
    expect(built.kind).toBe("created_invoice");
    const review = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_transmitted",
        direction: "sale",
        externalRef: "400000000000778",
        reviewReason: "base_differs",
      }),
      { readSale },
    );
    expect(review.kind).toBe("flagged");
    expect(review).not.toHaveProperty("expenseId");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(
        eq(documentFlags.id, (review as { flagIds: string[] }).flagIds[0]),
      );
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.SOURCE_REVIEW);
    expect(flag.documentId).toBeNull();
    expect(readSale).toHaveBeenCalledTimes(1);
    expect(await expensesOf(orgId)).toHaveLength(0);
  });

  it("P-12 a purchase record whose MARK is a submission of an invoice OpenTab sent links to that invoice", async () => {
    const orgId = await newOrg();
    const inv = await seedSaleInvoice(db(), orgId);
    await db().insert(countryIntegrationSubmissions).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      documentId: inv.id,
      externalId: "400000000000555",
    });
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ externalRef: "400000000000555" }),
    );
    expect(out).toMatchObject({ kind: "linked", documentId: inv.id });
    expect(await expensesOf(orgId)).toHaveLength(0);
  });

  it("P-13 a record with a review reason is flagged beside its matching expense, never linked", async () => {
    const orgId = await newOrg();
    const typed = await seedBill(db(), orgId, {
      supplierInvoiceNumber: "TPY 0012",
    });
    const record = sourceRecord({ reviewReason: "base_differs" });
    const out = await ingestSourceRecord(orgId, record);
    expect(out.kind).toBe("flagged");
    const [flag] = await flagsOf(orgId);
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.SOURCE_REVIEW);
    expect(flag.documentId).toBe(typed.id);
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowsOf(orgId))[0].documentId).toBeNull();
    expect((await ingestSourceRecord(orgId, record)).kind).toBe("duplicate");
  });

  it("P-14 every expense these paths create carries a src: key", async () => {
    const orgId = await newOrg();
    await ingestSourceRecord(orgId, sourceRecord({ source: "mailbox" }));
    await dispatchInvoice(ctx(orgId), { ...invoice(mark()), uid: "UID-P14" });
    await mail(orgId, readOf({ documentNumber: "Z 9", amount: "10.00" }));
    const made = await expensesOf(orgId);
    expect(made.length).toBeGreaterThanOrEqual(3);
    expect(made.every((e) => e.importIdempotencyKey?.startsWith("src:"))).toBe(
      true,
    );
  });

  it("P-16 a mail copy books alone when the waiting tax office row states other VAT, and that row gets a card on its own turn", async () => {
    const orgId = await newOrg();
    const ref = mark();
    await ingestSourceRecord(
      orgId,
      toSourceRecord(
        invoice(ref, { series: "A", aa: "0001", date: "2026-03-10" }),
        "received",
      ),
      { manualOnly: true },
    );
    const out = await mail(orgId, readOf());
    expect(out.out.kind).toBe("created");
    const [expense] = await expensesOf(orgId);
    const waiting = await rowOf(orgId, ref);
    expect(waiting.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    // The waiting row is settled on its own turn: a card that names the expense.
    await leaveUnsettled(orgId, waiting.id);
    const next = await resumeSourceRecord(orgId, waiting.id);
    expect(next?.kind).toBe("flagged");
    const flags = await flagsOf(orgId);
    expect(flags).toHaveLength(1);
    expect(flags[0].documentId).toBe(expense.id);
    expect(await expensesOf(orgId)).toHaveLength(1);
  });
});
