import { settleRow } from "./helpers/ingest";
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
  inboxItems,
  INBOX_ITEM_STATUS,
  type InboxItem,
  documents,
} from "@opentab/db/schema";
import {
  saleRow,
  seedCreditNote,
  seedInvoice,
  seedOrg,
} from "./helpers/documents-fixtures";
import { purchasesOf } from "./helpers/purchase-view";

const { dbHolder, afterDecide } = vi.hoisted(() => ({
  afterDecide: {
    run: null as null | ((db: never) => Promise<void>),
    // Replaces the decision, to test the recheck of a link decided earlier.
    decision: null as null | ((found: unknown) => unknown),
  },
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/source-sale", () => ({
  writeSourceSale: async (_db: unknown, _org: string, row: InboxItem) => ({
    documentId: row.kind === "credit_note" ? "built-credit" : "built-invoice",
  }),
}));
// Lets a test change the invoice between the decision and the link.
vi.mock("@/lib/inbox/reconcile", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/reconcile")>();
  return {
    ...real,
    reconcileDocument: async (
      ...args: Parameters<typeof real.reconcileDocument>
    ) => {
      const found = await real.reconcileDocument(...args);
      // The open scope's db: the base db would wait for the scope to end.
      await afterDecide.run?.(args[0] as never);
      return afterDecide.decision
        ? (afterDecide.decision(found) as typeof found)
        : found;
    },
  };
});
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

import { describeExceptions, listExceptions } from "./helpers/inbox-readers";
import { resolveFlag } from "./helpers/inbox-writers";

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const readSale = vi.fn(() => ({}) as never);
const builders = { readSale };

const settle = (row: InboxItem, options = builders) =>
  settleRow(row.orgId, row, options as never);
const credit = (over: Partial<typeof inboxItems.$inferInsert> = {}) =>
  saleRow(db(), orgId, { kind: "credit_note", amount: "50.00", ...over });
const flags = (org = orgId) =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, org));
const rowOf = async (id: string) =>
  (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  vi.clearAllMocks();
  afterDecide.run = null;
  afterDecide.decision = null;
  orgId = await seedOrg(db(), `settle-sale-${++slug}`);
});

describe("settleSale: invoices", () => {
  it("SS-1 builds an invoice when nothing matches", async () => {
    const row = await saleRow(db(), orgId);
    expect(await settle(row)).toEqual({
      kind: "created_invoice",
      inboxItemId: row.id,
      documentId: "built-invoice",
    });
    expect(readSale).toHaveBeenCalledTimes(1);
    expect(await flags()).toHaveLength(0);
  });

  it("SS-2 links an equal typed invoice and builds nothing", async () => {
    const inv = await seedInvoice(db(), orgId);
    const row = await saleRow(db(), orgId);
    expect(await settle(row)).toEqual({
      kind: "linked",
      inboxItemId: row.id,
      documentId: inv.id,
    });
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: inv.id,
      linkMethod: "vat_number_amount",
    });
    expect(readSale).not.toHaveBeenCalled();
    expect(await flags()).toHaveLength(0);
  });

  it("SS-3 flags another total with the differences, and builds nothing", async () => {
    const inv = await seedInvoice(db(), orgId, { total: "130.00" });
    const row = await saleRow(db(), orgId);
    expect(await settle(row)).toMatchObject({ kind: "flagged" });
    const [flag] = await flags();
    expect(flag).toMatchObject({ kind: "number_conflict", documentId: inv.id });
    expect(flag.detailJson).toMatchObject({
      reason: "values_differ",
      differences: [expect.objectContaining({ field: "amount" })],
    });
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(readSale).not.toHaveBeenCalled();
  });

  it("SS-4 flags a missing number as a possible duplicate", async () => {
    const inv = await seedInvoice(db(), orgId);
    const row = await saleRow(db(), orgId, {
      documentNumber: null,
      documentNumberNormalized: null,
      bareNumber: null,
    });
    await settle(row);
    expect(await flags()).toMatchObject([
      { kind: "possible_duplicate", documentId: inv.id },
    ]);
  });

  it("SS-5 flags a cancelled invoice as cancelled, and links the live one", async () => {
    await seedInvoice(db(), orgId, { status: "void" });
    const row = await saleRow(db(), orgId);
    await settle(row);
    const [flag] = await flags();
    expect(flag.kind).toBe("number_conflict");
    expect(flag.detailJson).toMatchObject({ reason: "cancelled" });
    // The card says why: the amounts are equal, so they would show nothing.
    const [card] = await describeExceptions(
      orgId,
      (await listExceptions(orgId)).filter((r) => r.flagId === flag.id),
    );
    expect(card.reason).toBe("cancelled");

    const org2 = await seedOrg(db(), `settle-sale-live-${slug}`);
    await seedInvoice(db(), org2, {
      status: "void",
      number: "A0040",
    });
    const live = await seedInvoice(db(), org2);
    const row2 = await saleRow(db(), org2);
    expect(await settle(row2)).toMatchObject({
      kind: "linked",
      documentId: live.id,
    });
  });

  it("SS-6 links the second MARK of one UID to its sibling's invoice, or flags other values", async () => {
    const inv = await seedInvoice(db(), orgId);
    await saleRow(db(), orgId, {
      sourceUid: "UID-X",
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: inv.id,
    });
    const second = await saleRow(db(), orgId, { sourceUid: "UID-X" });
    expect(await settle(second)).toMatchObject({
      kind: "linked",
      documentId: inv.id,
    });
    expect((await rowOf(second.id)).linkMethod).toBe("uid");

    const other = await saleRow(db(), orgId, {
      sourceUid: "UID-X",
      amount: "130.00",
    });
    expect(await settle(other)).toMatchObject({ kind: "flagged" });
    const [flag] = await flags();
    expect(flag.detailJson).toMatchObject({
      reason: "source_differs",
      differences: [expect.objectContaining({ field: "amount" })],
    });
    expect(readSale).not.toHaveBeenCalled();
  });

  it("SS-6b links a second MARK by UID although the invoice total differs from the record (stamp duty)", async () => {
    const inv = await seedInvoice(db(), orgId, { total: "124.00" });
    await saleRow(db(), orgId, {
      sourceUid: "UID-D",
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: inv.id,
      amount: "126.00",
    });
    const second = await saleRow(db(), orgId, {
      sourceUid: "UID-D",
      amount: "126.00",
    });
    expect(await settle(second)).toMatchObject({
      kind: "linked",
      documentId: inv.id,
    });
  });

  it("SS-19 rechecks the tax ID the way the decision compares it", async () => {
    const inv = await seedInvoice(db(), orgId);
    const row = await saleRow(db(), orgId, {
      counterpartyTaxId: "EL987654321",
    });
    expect(await settle(row)).toMatchObject({
      kind: "linked",
      documentId: inv.id,
    });
  });

  it("SS-21 the recheck never links a tax ID that cannot be read to an invoice without one", async () => {
    const inv = await seedInvoice(db(), orgId, { counterpartyTaxId: null });
    afterDecide.decision = () => ({
      kind: "link",
      via: "number_amount",
      target: { type: "invoice", id: inv.id },
    });
    const row = await saleRow(db(), orgId, { counterpartyTaxId: "n/a" });
    expect(await settle(row)).toMatchObject({ kind: "flagged" });
    expect(await rowOf(row.id)).toMatchObject({ documentId: null });
  });

  it("SS-20 a UID link refused because the invoice was cancelled meanwhile is a cancelled card", async () => {
    const inv = await seedInvoice(db(), orgId, { total: "124.00" });
    await saleRow(db(), orgId, {
      sourceUid: "UID-C",
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: inv.id,
      amount: "126.00",
    });
    const second = await saleRow(db(), orgId, {
      sourceUid: "UID-C",
      amount: "126.00",
    });
    afterDecide.run = async (tx: ReturnType<typeof db>) => {
      await tx
        .update(documents)
        .set({ status: "void" })
        .where(eq(documents.id, inv.id));
    };
    expect(await settle(second)).toMatchObject({ kind: "flagged" });
    const [flag] = await flags();
    expect(flag.detailJson).toMatchObject({ reason: "cancelled" });
  });

  it("SS-7 ignores a record whose UID sibling a person ignored, not that of the tax office", async () => {
    const inv = await seedInvoice(db(), orgId);
    await saleRow(db(), orgId, {
      sourceUid: "UID-Y",
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "flag_dismissed",
      documentId: null,
    });
    const row = await saleRow(db(), orgId, { sourceUid: "UID-Y" });
    expect(await settle(row)).toEqual({
      kind: "ignored",
      inboxItemId: row.id,
    });
    expect(await rowOf(row.id)).toMatchObject({
      ignoreReason: "same_uid_as_ignored",
      documentId: null,
    });
    expect(readSale).not.toHaveBeenCalled();
    expect(await flags()).toHaveLength(0);

    await db().delete(documents).where(eq(documents.id, inv.id));
    await saleRow(db(), orgId, {
      sourceUid: "UID-Z",
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "cancelled_in_source",
    });
    const next = await saleRow(db(), orgId, { sourceUid: "UID-Z" });
    expect(await settle(next)).toMatchObject({ kind: "created_invoice" });
  });

  it("SS-8 manualOnly links but never builds; ignoreIfUnmatched ignores only a miss", async () => {
    const row = await saleRow(db(), orgId);
    expect(
      await settle(row, { ...builders, manualOnly: true } as never),
    ).toEqual({
      kind: "unmatched",
      inboxItemId: row.id,
    });
    expect(readSale).not.toHaveBeenCalled();

    const ignore = { ...builders, ignoreIfUnmatched: "sync_old" } as never;
    expect(await settle(row, ignore)).toMatchObject({ kind: "ignored" });
    const inv = await seedInvoice(db(), orgId);
    // Cancelled itself: it does not hold the invoice for another record.
    const again = await saleRow(db(), orgId, {
      rawPayloadJson: { cancelledByMark: "400000000000901" },
    });
    expect(await settle(again, ignore)).toMatchObject({
      kind: "linked",
      documentId: inv.id,
    });
    const other = await saleRow(db(), orgId, { amount: "130.00" });
    expect(await settle(other, ignore)).toMatchObject({ kind: "flagged" });
    expect((await rowOf(other.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("SS-8b ignores another value once another record holds the invoice", async () => {
    const inv = await seedInvoice(db(), orgId);
    await saleRow(db(), orgId, { documentId: inv.id });
    const replaced = await saleRow(db(), orgId, { amount: "130.00" });
    const ignore = { ...builders, ignoreIfUnmatched: "sync_old" } as never;
    expect(await settle(replaced, ignore)).toMatchObject({ kind: "ignored" });
    expect(await flags()).toEqual([]);
  });

  it("SS-9 a record in another currency stays unmatched, or is flagged for a currency difference", async () => {
    const row = await saleRow(db(), orgId, { currency: "USD" });
    expect(await settle(row)).toMatchObject({ kind: "unmatched" });
    await seedInvoice(db(), orgId);
    expect(await settle(row)).toMatchObject({ kind: "flagged" });
    const [flag] = await flags();
    expect(flag.detailJson).toMatchObject({
      differences: [expect.objectContaining({ field: "currency" })],
    });
  });

  it("SS-9b an issued record without a currency waits for review", async () => {
    const row = await saleRow(db(), orgId, { currency: null });
    await expect(settleRow(orgId, row, builders)).resolves.toMatchObject({
      kind: "unmatched",
    });
    expect(readSale).not.toHaveBeenCalled();
  });

  it("SS-11 several invoices of one number flag with no value compare; one equal links", async () => {
    await seedInvoice(db(), orgId, { total: "130.00" });
    await seedInvoice(db(), orgId, {
      total: "140.00",
      number: "A-0040",
    });
    const row = await saleRow(db(), orgId);
    await settle(row);
    const [flag] = await flags();
    expect(flag.detailJson).toMatchObject({
      reason: "several",
      differences: [],
    });

    const org2 = await seedOrg(db(), `settle-sale-eq-${slug}`);
    await seedInvoice(db(), org2, { total: "130.00" });
    const equal = await seedInvoice(db(), org2, { number: "A-0040" });
    expect(await settle(await saleRow(db(), org2))).toMatchObject({
      kind: "linked",
      documentId: equal.id,
    });
  });

  it("SS-13 a record with no amount flags and never links", async () => {
    await seedInvoice(db(), orgId);
    const row = await saleRow(db(), orgId, { amount: null });
    expect(await settle(row)).toMatchObject({ kind: "flagged" });
    expect((await rowOf(row.id)).documentId).toBeNull();
    expect(readSale).not.toHaveBeenCalled();
  });

  it("SS-14 a row settled meanwhile is a duplicate and nothing is written", async () => {
    const stale = await saleRow(db(), orgId);
    await db()
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.IGNORED })
      .where(eq(inboxItems.id, stale.id));
    expect(await settle(stale)).toEqual({
      kind: "duplicate",
      inboxItemId: stale.id,
    });
    expect(readSale).not.toHaveBeenCalled();
    expect(await flags()).toHaveLength(0);
  });

  it("SS-15 an invoice of another organisation is never seen", async () => {
    const other = await seedOrg(db(), `settle-sale-other-${slug}`);
    await seedInvoice(db(), other);
    const row = await saleRow(db(), orgId);
    expect(await settle(row)).toMatchObject({ kind: "created_invoice" });
    expect(await flags(other)).toHaveLength(0);
    expect(
      (
        await db()
          .select()
          .from(documents)
          .where(and(eq(documents.orgId, other), eq(documents.kind, "invoice")))
      ).length,
    ).toBe(1);
  });

  it("SS-16 a sale never becomes a purchase", async () => {
    await settle(await saleRow(db(), orgId));
    expect(await purchasesOf(db(), orgId)).toHaveLength(0);
  });

  it("SS-17 a double click on a card resolves it once", async () => {
    await seedInvoice(db(), orgId, { total: "130.00" });
    const row = await saleRow(db(), orgId);
    await settle(row);
    const [flag] = await flags();
    const first = await resolveFlag(orgId, flag.id, "dismiss");
    expect(first.kind).not.toBe("not_found");
    expect(await resolveFlag(orgId, flag.id, "dismiss")).toEqual({
      kind: "unsupported",
      reason: "already_settled",
    });
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.IGNORED);
  });

  it("SS-18 a submitted MARK links before any decision", async () => {
    const inv = await seedInvoice(db(), orgId, { total: "999.00" });
    const { countryIntegrationSubmissions } =
      await import("@opentab/db/schema");
    const row = await saleRow(db(), orgId, { externalRef: "MARK-OWN-1" });
    await db().insert(countryIntegrationSubmissions).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      documentId: inv.id,
      externalId: "MARK-OWN-1",
    });
    expect(await settleRow(orgId, row, builders)).toMatchObject({
      kind: "linked",
      documentId: inv.id,
    });
    expect((await rowOf(row.id)).linkMethod).toBe("mark");
  });
});

describe("settleSale: the recheck under the lock", () => {
  const edits = [
    [
      "total",
      {
        lineNetTotal: "106.00",
        taxExclusiveTotal: "106.00",
        vatTotal: "24.00",
        taxInclusiveTotal: "130.00",
        payableTotal: "130.00",
      },
    ],
    [
      "VAT",
      {
        lineNetTotal: "124.00",
        taxExclusiveTotal: "124.00",
        vatTotal: "0.00",
        taxInclusiveTotal: "124.00",
        payableTotal: "124.00",
      },
    ],
    ["number", { number: "B 0099" }],
    ["client VAT number", { counterpartyTaxId: "111222333" }],
    ["status (cancelled)", { status: "void" }],
    ["currency", { currencyCode: "USD" }],
  ] as const;

  it.each(edits)(
    "SS-12 flags instead of linking when the invoice %s changed",
    async (_n, edit) => {
      const inv = await seedInvoice(db(), orgId);
      afterDecide.run = async (tx: ReturnType<typeof db>) => {
        await tx.update(documents).set(edit).where(eq(documents.id, inv.id));
      };
      const row = await saleRow(db(), orgId);
      expect(await settle(row)).toMatchObject({ kind: "flagged" });
      expect(await rowOf(row.id)).toMatchObject({
        documentId: null,
        status: INBOX_ITEM_STATUS.UNMATCHED,
      });
      const [flag] = await flags();
      expect(flag).toMatchObject({
        kind: "number_conflict",
        documentId: inv.id,
      });
      expect(flag.detailJson).toMatchObject({ reason: expect.any(String) });
    },
  );

  it.each(edits)(
    "SS-12 flags instead of linking when the credit note %s changed",
    async (_n, edit) => {
      const cn = await seedCreditNote(db(), orgId, {
        total: "50.00",
        vat: "9.68",
      });
      afterDecide.run = async (tx: ReturnType<typeof db>) => {
        await tx.update(documents).set(edit).where(eq(documents.id, cn.id));
      };
      const row = await credit({ bookedVat: "9.68" });
      expect(await settle(row)).toMatchObject({ kind: "flagged" });
      expect(await rowOf(row.id)).toMatchObject({
        documentId: null,
        status: INBOX_ITEM_STATUS.UNMATCHED,
      });
      const [flag] = await flags();
      expect(flag).toMatchObject({
        kind: "number_conflict",
        documentId: cn.id,
      });
    },
  );
});

describe("settleSale: credit notes", () => {
  const seedFifty = (over: Parameters<typeof seedCreditNote>[2] = {}) =>
    seedCreditNote(db(), orgId, { total: "50.00", vat: "9.68", ...over });

  it("SS-10 links an equal credit note, whatever its stored sign", async () => {
    const cn = await seedFifty({ total: "50.00", vat: "9.68" });
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row)).toEqual({
      kind: "linked",
      inboxItemId: row.id,
      documentId: cn.id,
    });
    expect(await rowOf(row.id)).toMatchObject({
      documentId: cn.id,
    });
    expect(readSale).not.toHaveBeenCalled();
  });

  it("SS-10 flags another total with the credit note as target and an unsigned amount", async () => {
    const cn = await seedCreditNote(db(), orgId, {
      total: "60.00",
      vat: "9.68",
    });
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row)).toMatchObject({ kind: "flagged" });
    const [flag] = await flags();
    expect(flag).toMatchObject({
      kind: "number_conflict",
      documentId: cn.id,
    });
    expect(flag.detailJson).toMatchObject({
      documentAmount: "50.00",
      canonicalAmount: "60.00",
      differences: [expect.objectContaining({ field: "amount" })],
    });
    expect(readSale).not.toHaveBeenCalled();
  });

  it("SS-10 flags a credit note with another VAT", async () => {
    await seedFifty({ vat: "0.00" });
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row)).toMatchObject({ kind: "flagged" });
    expect(await rowOf(row.id)).toMatchObject({ documentId: null });
  });

  it("SS-10 flags a missing number as a possible duplicate on the credit note", async () => {
    const cn = await seedFifty();
    const row = await credit({
      bookedVat: "9.68",
      documentNumber: null,
      documentNumberNormalized: null,
      bareNumber: null,
    });
    await settle(row);
    expect(await flags()).toMatchObject([
      {
        kind: "possible_duplicate",
        documentId: cn.id,
      },
    ]);
  });

  it("SS-10 builds a credit note when nothing matches, and frees a cancelled external number", async () => {
    await seedFifty({
      status: "void",
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row)).toEqual({
      kind: "created_credit_note",
      inboxItemId: row.id,
      documentId: "built-credit",
    });
  });

  it("SS-10 a live credit note beats a cancelled one of the same number", async () => {
    await seedFifty({
      status: "void",
      number: "A-0040",
    });
    const live = await seedFifty();
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row)).toMatchObject({
      kind: "linked",
      documentId: live.id,
    });
  });

  it("SS-10 an invoice of the same number and amount is never linked to a credit note", async () => {
    await seedInvoice(db(), orgId, { total: "50.00", vat: "9.68" });
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row)).toMatchObject({ kind: "created_credit_note" });
    expect((await rowOf(row.id)).documentId).toBeNull();
  });

  it("SS-10 several credit notes of one number flag as several", async () => {
    await seedFifty({ total: "60.00", number: "A 0040" });
    await seedFifty({ total: "70.00", number: "A-0040" });
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row)).toMatchObject({ kind: "flagged" });
    const [flag] = await flags();
    expect(flag.detailJson).toMatchObject({ reason: "several" });
  });

  it("SS-10 links a second MARK of one UID to its sibling's credit note, even when the totals differ", async () => {
    const cn = await seedFifty({ total: "52.00" });
    await credit({
      sourceUid: "UID-C1",
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: cn.id,
    });
    const second = await credit({ sourceUid: "UID-C1" });
    expect(await settle(second)).toMatchObject({
      kind: "linked",
      documentId: cn.id,
    });
    expect((await rowOf(second.id)).linkMethod).toBe("uid");
  });

  it("SS-10 a second MARK of one UID whose credit note was cancelled is flagged as cancelled", async () => {
    const cn = await seedFifty();
    await credit({
      sourceUid: "UID-C2",
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: cn.id,
    });
    await db()
      .update(documents)
      .set({ status: "void" })
      .where(eq(documents.id, cn.id));
    const second = await credit({ sourceUid: "UID-C2" });
    expect(await settle(second)).toMatchObject({ kind: "flagged" });
    expect((await rowOf(second.id)).documentId).toBeNull();
    const [flag] = await flags();
    expect(flag.detailJson).toMatchObject({ reason: "cancelled" });
  });

  it("SS-8 a manualOnly credit note links to an equal one and builds nothing otherwise", async () => {
    const cn = await seedFifty();
    const manual = { ...builders, manualOnly: true };
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row, manual as never)).toMatchObject({
      kind: "linked",
      documentId: cn.id,
    });
    const other = await credit({ documentNumberNormalized: "Z9" });
    expect(await settle(other, manual as never)).toMatchObject({
      kind: "unmatched",
    });
    expect(readSale).not.toHaveBeenCalled();
  });

  it("SS-15 a credit note of another organisation is never seen", async () => {
    const other = await seedOrg(db(), `settle-sale-other-${++slug}`);
    await seedCreditNote(db(), other, { total: "50.00", vat: "9.68" });
    const row = await credit({ bookedVat: "9.68" });
    expect(await settle(row)).toMatchObject({ kind: "created_credit_note" });
  });

  it("SS-16 a credit note never becomes a purchase or an invoice", async () => {
    await settle(await credit({ bookedVat: "9.68" }));
    expect(await purchasesOf(db(), orgId)).toHaveLength(0);
    expect(readSale).toHaveBeenCalledTimes(1);
  });
});

describe("settleSale: every review gives the person something to read", () => {
  it("stores a reason, and differences unless the reason says it all", async () => {
    await seedInvoice(db(), orgId, { status: "void" });
    await seedInvoice(db(), orgId, { total: "130.00", number: "B 1" });
    await seedInvoice(db(), orgId, { total: "131.00", number: "C 1" });
    await settle(await saleRow(db(), orgId)); // cancelled
    await settle(
      await saleRow(db(), orgId, {
        documentNumber: "B 1",
        documentNumberNormalized: "B1",
        bareNumber: "1",
      }),
    ); // values differ
    const own = await seedInvoice(db(), orgId, { number: "D 1" });
    await saleRow(db(), orgId, {
      sourceUid: "UID-N",
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: own.id,
      documentNumber: "D 1",
      documentNumberNormalized: "D1",
    });
    await db()
      .update(documents)
      .set({ status: "void" })
      .where(and(eq(documents.id, own.id)));
    await settle(
      await saleRow(db(), orgId, {
        sourceUid: "UID-N",
        documentNumber: "D 1",
        documentNumberNormalized: "D1",
      }),
    ); // cancelled sibling
    const all = await flags();
    expect(all).toHaveLength(3);
    for (const f of all) {
      const detail = f.detailJson as {
        reason?: string;
        differences?: unknown[];
      };
      expect(detail.reason).toBeTruthy();
      const listed = (detail.differences ?? []).length > 0;
      expect(listed || ["cancelled", "several"].includes(detail.reason!)).toBe(
        true,
      );
    }
  });
});
