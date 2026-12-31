import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import {
  planFor,
  seedOrg,
  storedRow,
  seedFile,
} from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

import { purchaseFiles, purchasesOf, seedBill } from "./helpers/purchase-view";
import { getFxRateWithFallback } from "@/lib/fx";
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import {
  draftKeyFor,
  raiseAmountMismatch,
  type IngestOptions,
} from "@/lib/inbox";
import { isLegitimatelyUnmatched } from "@/lib/inbox/ingest";
import * as reconcileModule from "@/lib/inbox/reconcile";
import {
  settlePurchase,
  settleSourceReview,
} from "@/lib/inbox/settle-purchase";
import { insertKeyedDraft } from "@/lib/inbox/claim";
import { BuildError } from "@/lib/country/providers/gr/integrations/mydata/inbound/received-builder";

describe("settlePurchase", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const newOrg = () => seedOrg(db(), `settle-${(n += 1)}-${randomUUID()}`);
  const uid = () => `UID-${(n += 1)}`;

  /** `prepare` returning a trusted plan of this total and VAT, as a spy. */
  const preparing = (
    org: string,
    total = "124.00",
    vat = "24.00",
    number?: string,
  ) =>
    vi.fn(async () =>
      planFor(dbHolder.current, org, total, vat, { trusted: true, number }),
    );

  const settle = (org: string, row: InboxItem, o: IngestOptions = {}) =>
    settlePurchase(org, row, { prepare: preparing(org), ...o });

  const reread = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

  async function counts(org: string) {
    const rows = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, org));
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    return {
      expenses: (await purchasesOf(db(), org)).length,
      matched: rows.filter((r) => r.status === INBOX_ITEM_STATUS.MATCHED)
        .length,
      unmatched: rows.filter((r) => r.status === INBOX_ITEM_STATUS.UNMATCHED)
        .length,
      flags: flags.map((f) => f.kind),
    };
  }

  /** Books a received record for real and returns its expense id. */
  async function book(
    org: string,
    row: InboxItem,
    total = "124.00",
    number?: string,
  ) {
    const out = await settle(org, row, {
      prepare: preparing(
        org,
        total,
        total === "124.00" ? "24.00" : "0.00",
        number,
      ),
    });
    if (out.kind !== "created") throw new Error(`not booked: ${out.kind}`);
    return out.expenseId;
  }

  /** A negative expense of a supplier credit note, number CN-1. */
  const creditExpense = (org: string, total = "-50.00") =>
    seedBill(db(), org, {
      supplierInvoiceNumber: "CN-1",
      total,
      subtotal: total,
      taxAmount: "0.00",
      taxRate: "0.00",
    });

  const creditRow = (
    org: string,
    over: Partial<typeof inboxItems.$inferInsert> = {},
  ) =>
    storedRow(db(), org, {
      kind: "supplier_credit",
      amount: "50.00",
      bookedVat: null,
      documentNumber: "CN-1",
      documentNumberNormalized: "CN1",
      ...over,
    });

  it("S-1 an empty org: books one expense under the UID key", async () => {
    const org = await newOrg();
    const r1 = await storedRow(db(), org, { sourceUid: "U1" });
    const prepare = preparing(org);
    const out = await settle(org, r1, { prepare });
    expect(out).toMatchObject({ kind: "created", inboxItemId: r1.id });
    const [e] = await purchasesOf(db(), org);
    expect(e.importIdempotencyKey).toBe(draftKeyFor(r1));
    expect(e.importIdempotencyKey).toMatch(
      /^src:mydata_received:[0-9a-f]{32}$/,
    );
    const row = await reread(r1.id);
    expect(row.linkMethod).toBe(INBOX_ITEM_LINK_METHOD.NEW);
    expect(row.documentId).toBe(e.id);
    expect(await counts(org)).toMatchObject({ expenses: 1, flags: [] });
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("S-2 a second record of the UID with equal values links, without a plan", async () => {
    const org = await newOrg();
    const u = uid();
    const e1 = await book(org, await storedRow(db(), org, { sourceUid: u }));
    const r2 = await storedRow(db(), org, { sourceUid: u });
    const prepare = preparing(org);
    expect(await settle(org, r2, { prepare })).toMatchObject({
      kind: "linked",
      expenseId: e1,
    });
    expect((await reread(r2.id)).linkMethod).toBe(INBOX_ITEM_LINK_METHOD.UID);
    expect(await counts(org)).toMatchObject({ expenses: 1, flags: [] });
    expect(prepare).not.toHaveBeenCalled();
  });

  it("S-3 another amount under the UID flags the first expense", async () => {
    const org = await newOrg();
    const u = uid();
    const e1 = await book(org, await storedRow(db(), org, { sourceUid: u }));
    const r2 = await storedRow(db(), org, {
      sourceUid: u,
      amount: "150.00",
      bookedVat: "30.00",
    });
    const prepare = preparing(org);
    const out = await settle(org, r2, { prepare });
    expect(out.kind).toBe("flagged");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      documentId: e1,
    });
    expect(flag.detailJson).toMatchObject({
      differences: [
        { field: "amount", ours: "124.00", theirs: "150.00" },
        { field: "vat", ours: "24.00", theirs: "30.00" },
      ],
    });
    expect((await reread(r2.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect((await counts(org)).expenses).toBe(1);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("S-4 the closest of two UID siblings: the equal one links, else the nearer amount is flagged", async () => {
    const org = await newOrg();
    const u = uid();
    const e1 = await book(org, await storedRow(db(), org, { sourceUid: u }));
    const e2 = await seedBill(db(), org, {
      total: "186.00",
      taxAmount: "36.00",
      importKey: "own-key-1",
    });
    await storedRow(db(), org, {
      sourceUid: u,
      amount: "186.00",
      bookedVat: "36.00",
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: e2.id,
    });
    const r3 = await storedRow(db(), org, {
      sourceUid: u,
      amount: "186.00",
      bookedVat: "36.00",
    });
    expect(await settle(org, r3)).toMatchObject({
      kind: "linked",
      expenseId: e2.id,
    });
    expect((await reread(r3.id)).linkMethod).toBe(INBOX_ITEM_LINK_METHOD.UID);
    const r4 = await storedRow(db(), org, {
      sourceUid: u,
      amount: "200.00",
      bookedVat: "36.00",
    });
    expect((await settle(org, r4)).kind).toBe("flagged");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboxItemId, r4.id));
    expect(flag.documentId).toBe(e2.id);
    expect(flag.documentId).not.toBe(e1);
    expect(flag.detailJson).toMatchObject({
      differences: [{ field: "amount", ours: "186.00", theirs: "200.00" }],
    });
    expect((await counts(org)).expenses).toBe(2);
  });

  it("S-5 a record whose UID a person ignored is ignored; a cancelled one does not count", async () => {
    const org = await newOrg();
    const u = uid();
    await storedRow(db(), org, {
      sourceUid: u,
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "user_ignored",
    });
    const r2 = await storedRow(db(), org, { sourceUid: u });
    expect((await settle(org, r2)).kind).toBe("ignored");
    expect((await reread(r2.id)).ignoreReason).toBe("same_uid_as_ignored");
    expect((await counts(org)).expenses).toBe(0);

    const other = await newOrg();
    const v = uid();
    await storedRow(db(), other, {
      sourceUid: v,
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "cancelled_in_source",
    });
    const r3 = await storedRow(db(), other, { sourceUid: v });
    expect((await settle(other, r3)).kind).toBe("created");
  });

  it("S-6 a waiting copy and the arriving record become one expense", async () => {
    const org = await newOrg();
    const w = await storedRow(db(), org, { source: "mailbox" });
    const r = await storedRow(db(), org, { sourceUid: uid() });
    expect((await settle(org, r)).kind).toBe("created");
    expect(await counts(org)).toMatchObject({
      expenses: 1,
      matched: 2,
      unmatched: 0,
    });
    expect((await reread(w.id)).linkMethod).toBe(INBOX_ITEM_LINK_METHOD.NEW);
  });

  it("S-7 a waiting copy with an open flag is left alone; a differing one gets no card", async () => {
    const org = await newOrg();
    const w = await storedRow(db(), org, { source: "mailbox" });
    await db().insert(documentFlags).values({
      orgId: org,
      kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      inboxItemId: w.id,
    });
    const r = await storedRow(db(), org, { sourceUid: uid() });
    expect((await settle(org, r)).kind).toBe("created");
    expect((await reread(w.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect((await counts(org)).expenses).toBe(1);

    const other = await newOrg();
    const w2 = await storedRow(db(), other, {
      source: "mailbox",
      amount: "150.00",
      bookedVat: "30.00",
    });
    const r2 = await storedRow(db(), other, { sourceUid: uid() });
    expect((await settle(other, r2)).kind).toBe("created");
    expect(await counts(other)).toMatchObject({ expenses: 1, flags: [] });
    expect((await reread(w2.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("S-8 a purchase without a number is booked, with a suggestion card naming a nearby expense", async () => {
    const org = await newOrg();
    const e1 = await seedBill(db(), org, {
      supplierInvoiceNumber: "X-9",
      total: "124.00",
    });
    const held = await storedRow(db(), org, {
      source: "mydata_transmitted",
      documentNumber: "",
      documentNumberNormalized: "",
      sourceUid: uid(),
    });
    expect((await settle(org, held)).kind).toBe("created");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
      relatedDocumentId: e1.id,
    });
    expect((await counts(org)).expenses).toBe(2);

    const other = await newOrg();
    await seedBill(db(), other, {
      supplierInvoiceNumber: "X-9",
      total: "124.00",
    });
    const received = await storedRow(db(), other, {
      documentNumber: "",
      documentNumberNormalized: "",
      sourceUid: uid(),
    });
    expect((await settle(other, received)).kind).toBe("created");
    expect((await counts(other)).expenses).toBe(2);
    expect((await counts(other)).flags).toEqual(["suggested_match"]);

    const third = await newOrg();
    await seedBill(db(), third, {
      supplierInvoiceNumber: "X-9",
      total: "-50.00",
      subtotal: "-50.00",
      taxAmount: "0.00",
    });
    const credit = await creditRow(third, {
      source: "mydata_transmitted",
      documentNumber: "",
      documentNumberNormalized: "",
      sourceUid: uid(),
    });
    const out = await settle(third, credit, {
      prepare: preparing(third, "-50.00", "0.00"),
    });
    expect(out.kind).toBe("created");
    expect((await counts(third)).flags).toEqual(["suggested_match"]);
  });

  it("S-9 a credit note links to its negative expense: the sign is no difference", async () => {
    const org = await newOrg();
    const e = await creditExpense(org);
    const c = await creditRow(org);
    const prepare = preparing(org, "-50.00", "0.00");
    expect(await settle(org, c, { prepare })).toMatchObject({
      kind: "linked",
      expenseId: e.id,
    });
    expect((await reread(c.id)).linkMethod).toBe(
      INBOX_ITEM_LINK_METHOD.VAT_NUMBER_AMOUNT,
    );
    expect((await counts(org)).expenses).toBe(1);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("S-10 a credit note of another amount is an amount_mismatch, like an invoice", async () => {
    const org = await newOrg();
    await creditExpense(org, "-40.00");
    const c = await creditRow(org);
    expect((await settle(org, c)).kind).toBe("flagged");
    const flags = await db().select().from(documentFlags);
    const mine = flags.filter((f) => f.orgId === org);
    expect(mine).toHaveLength(1);
    expect(mine[0].kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(mine[0].detailJson).toMatchObject({
      differences: [{ field: "amount", ours: "40.00", theirs: "50.00" }],
    });
    expect((await counts(org)).expenses).toBe(1);
  });

  it("S-11 a credit note never links to a positive expense of the same number", async () => {
    const org = await newOrg();
    await seedBill(db(), org, {
      supplierInvoiceNumber: "CN-1",
      total: "50.00",
      subtotal: "50.00",
      taxAmount: "0.00",
    });
    const c = await creditRow(org);
    expect(
      await settle(org, c, { prepare: preparing(org, "-50.00", "0.00") }),
    ).toMatchObject({ kind: "created" });
    const rows = await purchasesOf(db(), org);
    expect(rows.map((e) => e.total).sort()).toEqual(["-50.00", "50.00"]);
  });

  it("S-12 a credit note without prepare and without a match stays unmatched", async () => {
    const org = await newOrg();
    const c = await creditRow(org);
    expect(await settlePurchase(org, c, {})).toMatchObject({
      kind: "unmatched",
    });
    expect(await counts(org)).toMatchObject({ expenses: 0, flags: [] });
    expect(
      await settle(org, c, { prepare: preparing(org, "-50.00", "0.00") }),
    ).toMatchObject({ kind: "created" });
  });

  it("S-13 a waiting mailed credit note joins the synced one", async () => {
    const org = await newOrg();
    const m = await creditRow(org, { source: "mailbox" });
    const c = await creditRow(org, { sourceUid: uid() });
    const out = await settle(org, c, {
      prepare: preparing(org, "-50.00", "0.00"),
    });
    expect(out.kind).toBe("created");
    const [e] = await purchasesOf(db(), org);
    expect(e.total).toBe("-50.00");
    const mail = await reread(m.id);
    expect(mail.status).toBe(INBOX_ITEM_STATUS.MATCHED);
    expect(mail.linkMethod).toBe(INBOX_ITEM_LINK_METHOD.NEW);
  });

  it("S-14 a mailed credit note links to the booked one and attaches its file", async () => {
    const org = await newOrg();
    const c = await creditRow(org, { sourceUid: uid() });
    const e = await book(org, c, "-50.00", "CN-1");
    const m = await creditRow(org, {
      source: "mailbox",
      fileId: (
        await seedFile(db(), org, {
          sha256: "a".repeat(64),
          originalName: "cn.pdf",
          storageKey: "mail/cn.pdf",
        })
      ).id,
    });
    expect(await settlePurchase(org, m, {})).toMatchObject({
      kind: "linked",
      expenseId: e,
    });
    expect((await reread(m.id)).status).toBe(INBOX_ITEM_STATUS.MATCHED);
    expect((await counts(org)).expenses).toBe(1);
    expect(await purchaseFiles(db(), e)).toHaveLength(1);
  });

  it("S-15 manualOnly drafts nothing, but still links an equal expense", async () => {
    const org = await newOrg();
    const prepare = preparing(org);
    const a = await storedRow(db(), org, { sourceUid: uid() });
    expect(await settle(org, a, { manualOnly: true, prepare })).toMatchObject({
      kind: "unmatched",
    });
    expect((await counts(org)).expenses).toBe(0);
    expect(prepare).not.toHaveBeenCalled();

    const other = await newOrg();
    const e = await seedBill(db(), other);
    const b = await storedRow(db(), other, { sourceUid: uid() });
    expect(await settle(other, b, { manualOnly: true })).toMatchObject({
      kind: "linked",
      expenseId: e.id,
    });

    const third = await newOrg();
    const w = await storedRow(db(), third, { source: "mailbox" });
    const c = await storedRow(db(), third, { sourceUid: uid() });
    expect((await settle(third, c, { manualOnly: true })).kind).toBe(
      "unmatched",
    );
    expect((await reread(w.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect((await counts(third)).expenses).toBe(0);
  });

  it("S-16 ignoreIfUnmatched ignores what would be drafted, links the rest, books a suggestion", async () => {
    const ignore = { ignoreIfUnmatched: "cancelled_in_source" };
    const org = await newOrg();
    const a = await storedRow(db(), org, { sourceUid: uid() });
    expect((await settle(org, a, ignore)).kind).toBe("ignored");

    const o2 = await newOrg();
    const w = await storedRow(db(), o2, { source: "mailbox" });
    const b = await storedRow(db(), o2, { sourceUid: uid() });
    expect((await settle(o2, b, ignore)).kind).toBe("ignored");
    expect((await reread(w.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect((await counts(o2)).expenses).toBe(0);

    const o3 = await newOrg();
    const e = await seedBill(db(), o3);
    const c = await storedRow(db(), o3, { sourceUid: uid() });
    expect(await settle(o3, c, ignore)).toMatchObject({
      kind: "linked",
      expenseId: e.id,
    });

    const o4 = await newOrg();
    await seedBill(db(), o4, {
      supplierInvoiceNumber: "X-9",
      total: "200.00",
    });
    const d = await storedRow(db(), o4, {
      source: "mydata_transmitted",
      documentNumber: "",
      documentNumberNormalized: "",
      sourceUid: uid(),
    });
    // A cancelled record that would be drafted is ignored, suggestion or not.
    expect((await settle(o4, d, ignore)).kind).toBe("ignored");
    expect((await counts(o4)).flags).toEqual([]);
  });

  it("S-16b a draft that would book other VAT than the record states is refused with its own reason", async () => {
    const org = await newOrg();
    const r = await storedRow(db(), org, { sourceUid: uid() });
    const out = await settle(org, r, {
      prepare: async () => planFor(dbHolder.current, org, "124.00", "0.00"),
    });
    expect(out.kind).toBe("flagged");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
    });
    expect(flag.detailJson).toMatchObject({ reason: "draft_vat_differs" });
  });

  it("S-17 a record for review gets a source_review card naming the matching expense", async () => {
    const org = await newOrg();
    const e1 = await seedBill(db(), org);
    const r = await storedRow(db(), org, {
      amount: null,
      reviewReason: "supplier_vat_charged",
      sourceUid: uid(),
    });
    expect((await settleSourceReview(org, r, {})).kind).toBe("flagged");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
      documentId: e1.id,
    });
    expect((await reread(r.id)).documentId).toBeNull();

    const o2 = await newOrg();
    const r2 = await storedRow(db(), o2, {
      amount: null,
      reviewReason: "supplier_vat_charged",
    });
    await settleSourceReview(o2, r2, {});
    const [f2] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, o2));
    expect(f2.documentId).toBeNull();

    const o3 = await newOrg();
    const r3 = await storedRow(db(), o3, {
      amount: null,
      reviewReason: "supplier_vat_charged",
    });
    expect(
      (
        await settleSourceReview(o3, r3, {
          ignoreIfUnmatched: "cancelled_in_source",
        })
      ).kind,
    ).toBe("ignored");

    const o4 = await newOrg();
    await seedBill(db(), o4);
    const sale = await storedRow(db(), o4, {
      direction: "sale",
      source: "mydata_transmitted",
      amount: null,
      reviewReason: "supplier_vat_charged",
    });
    await settleSourceReview(o4, sale, {});
    const [f4] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, o4));
    expect(f4.documentId).toBeNull();
  });

  it("keeps a bill in the inbox when its currency takes no decimals", async () => {
    const org = await newOrg();
    const r = await storedRow(db(), org, { currency: "JPY", sourceUid: uid() });
    const prepare = vi.fn(async () => {
      const plan = await planFor(db(), org, "100.50", "0.00", {
        trusted: true,
      });
      Object.assign(plan.bill!.document, {
        currencyCode: "JPY",
        exchangeRate: "1",
      });
      return plan;
    });
    expect((await settle(org, r, { prepare })).kind).toBe("unmatched");
    expect((await reread(r.id)).buildFailure).toBe("too_many_decimals");
    // A person has to act: the job does not try again.
    expect(await isLegitimatelyUnmatched(org, r.id)).toBe(true);
    expect((await counts(org)).expenses).toBe(0);
  });

  it("S-18 a currency without a rate is not drafted, but still links", async () => {
    const org = await newOrg();
    const r = await storedRow(db(), org, { currency: "XYZ", sourceUid: uid() });
    expect((await settle(org, r)).kind).toBe("unmatched");
    expect((await counts(org)).expenses).toBe(0);

    // No rate can be fetched for the arriving record either; it needs none to link.
    vi.mocked(getFxRateWithFallback).mockRejectedValueOnce(
      new Error("no rate"),
    );
    const other = await newOrg();
    const e = await seedBill(db(), other, { currencyCode: "USD" });
    const r2 = await storedRow(db(), other, {
      currency: "USD",
      sourceUid: uid(),
    });
    expect(await settle(other, r2)).toMatchObject({
      kind: "linked",
      expenseId: e.id,
    });
  });

  it("S-19 afterInsert runs in the insert transaction; a throw leaves nothing", async () => {
    const org = await newOrg();
    const r = await storedRow(db(), org, { sourceUid: uid() });
    const out = await settle(org, r, {
      prepare: async () =>
        planFor(dbHolder.current, org, "124.00", "24.00", {
          trusted: true,
          afterInsert: async (tx, expense) => {
            await raiseAmountMismatch(tx, org, {
              documentId: expense.id,
              inboxItemId: r.id,
              documentAmount: "124.00",
              canonicalAmount: expense.total,
              reason: "lines_differ",
            });
          },
        }),
    });
    expect(out.kind).toBe("created");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flag.documentId).toBe((out as { expenseId: string }).expenseId);

    const o2 = await newOrg();
    const r2 = await storedRow(db(), o2, { sourceUid: uid() });
    await expect(
      settle(o2, r2, {
        prepare: async () =>
          planFor(dbHolder.current, o2, "124.00", "24.00", {
            trusted: true,
            afterInsert: async () => {
              throw new Error("boom");
            },
          }),
      }),
    ).rejects.toThrow("boom");
    expect(await counts(o2)).toMatchObject({
      expenses: 0,
      unmatched: 1,
      flags: [],
    });
  });

  describe("S-20 the key backstop: reconcile says new, the key exists", () => {
    const backstop = async (credit: boolean, amount: string) => {
      const org = await newOrg();
      const u = uid();
      const over = { sourceUid: u };
      const first = credit
        ? await creditRow(org, over)
        : await storedRow(db(), org, over);
      const total = credit ? "-50.00" : "124.00";
      const e1 = await book(org, first, total, credit ? "CN-1" : undefined);
      const second = credit
        ? await creditRow(org, { ...over, amount })
        : await storedRow(db(), org, {
            ...over,
            amount,
            bookedVat: amount === "124.00" ? "24.00" : "30.00",
          });
      const spy = vi
        .spyOn(reconcileModule, "reconcileDocument")
        .mockResolvedValue({ kind: "new" });
      try {
        const out = await settle(org, second, {
          prepare: credit
            ? preparing(org, `-${amount}`, "0.00", "CN-1")
            : preparing(org, amount, amount === "124.00" ? "24.00" : "30.00"),
        });
        return { org, e1, first, second, out };
      } finally {
        spy.mockRestore();
      }
    };

    it("S-20 equal values link to the first expense", async () => {
      const { org, e1, first, second, out } = await backstop(false, "124.00");
      expect(out).toMatchObject({ kind: "linked", expenseId: e1 });
      expect((await reread(first.id)).status).toBe(INBOX_ITEM_STATUS.MATCHED);
      expect((await reread(second.id)).documentId).toBe(e1);
      expect((await counts(org)).expenses).toBe(1);
    });

    it("S-20 another amount flags the first expense and stays unmatched", async () => {
      const { org, e1, second, out } = await backstop(false, "150.00");
      expect(out.kind).toBe("flagged");
      const [flag] = await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, org));
      expect(flag).toMatchObject({
        kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        documentId: e1,
      });
      expect((await reread(second.id)).status).toBe(
        INBOX_ITEM_STATUS.UNMATCHED,
      );
      expect((await counts(org)).expenses).toBe(1);
    });

    it("S-20c a credit note with equal values links: the plan's sign is the basis", async () => {
      const { org, e1, first, second, out } = await backstop(true, "50.00");
      expect(out).toMatchObject({ kind: "linked", expenseId: e1 });
      expect((await reread(first.id)).status).toBe(INBOX_ITEM_STATUS.MATCHED);
      expect((await reread(second.id)).documentId).toBe(e1);
      expect((await counts(org)).expenses).toBe(1);
    });

    it("S-20c a credit note of another amount is an amount_mismatch on the first expense", async () => {
      const { org, e1, second, out } = await backstop(true, "60.00");
      expect(out.kind).toBe("flagged");
      const [flag] = await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, org));
      expect(flag).toMatchObject({
        kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        documentId: e1,
      });
      expect(flag.detailJson).toMatchObject({
        differences: [{ field: "amount", ours: "50.00", theirs: "60.00" }],
      });
      expect((await reread(second.id)).status).toBe(
        INBOX_ITEM_STATUS.UNMATCHED,
      );
      expect((await counts(org)).expenses).toBe(1);
    });
  });

  it("S-21 a prepare that throws BuildError leaves the row, no expense, no flag", async () => {
    const org = await newOrg();
    const r = await storedRow(db(), org, { sourceUid: uid() });
    await expect(
      settle(org, r, {
        prepare: async () => {
          throw new BuildError("totals_mismatch");
        },
      }),
    ).rejects.toThrow("totals_mismatch");
    expect(await counts(org)).toMatchObject({
      expenses: 0,
      unmatched: 1,
      flags: [],
    });
  });

  it("S-22 a link or a review never calls prepare or makes a contact", async () => {
    const org = await newOrg();
    await seedBill(db(), org);
    const prepare = preparing(org);
    const a = await storedRow(db(), org, { sourceUid: uid() });
    await settle(org, a, { prepare });
    const b = await storedRow(db(), org, {
      amount: "150.00",
      bookedVat: "30.00",
      sourceUid: uid(),
    });
    await settle(org, b, { prepare });
    expect(prepare).not.toHaveBeenCalled();
    expect(
      await db().select().from(contacts).where(eq(contacts.orgId, org)),
    ).toHaveLength(0);
  });

  it("S-23 two records of one UID settled together make one expense", async () => {
    const org = await newOrg();
    const u = uid();
    const a = await storedRow(db(), org, { sourceUid: u });
    const b = await storedRow(db(), org, { sourceUid: u });
    const outs = await Promise.all([settle(org, a), settle(org, b)]);
    // The first turn also links the second record (a waiting copy of the UID).
    expect(outs.map((o) => o.kind)).toEqual(["created", "duplicate"]);
    expect(await counts(org)).toMatchObject({ expenses: 1, matched: 2 });
  });

  it("S-23b a stale snapshot of a settled row writes nothing and raises no card", async () => {
    const org = await newOrg();
    const r = await storedRow(db(), org, { sourceUid: uid() });
    expect((await settle(org, r)).kind).toBe("created");
    const again = await settle(org, { ...r, documentNumber: "" });
    expect(again.kind).toBe("duplicate");
    expect(await counts(org)).toMatchObject({ expenses: 1, flags: [] });
  });

  it("S-24 another organisation's expense is never a candidate", async () => {
    const org = await newOrg();
    const other = await newOrg();
    await seedBill(db(), other);
    const r = await storedRow(db(), org, { sourceUid: uid() });
    expect((await settle(org, r)).kind).toBe("created");
    expect(await counts(other)).toMatchObject({ expenses: 1, flags: [] });
    expect((await counts(org)).flags).toEqual([]);
  });

  it("S-25 a transmitted sale never becomes an expense", async () => {
    const org = await newOrg();
    const sale = await storedRow(db(), org, {
      direction: "sale",
      source: "mydata_transmitted",
      sourceUid: uid(),
    });
    await expect(settle(org, sale)).rejects.toThrow();
    const plan = await planFor(dbHolder.current, org, "124.00", "24.00");
    await expect(
      db().transaction(async (tx) =>
        insertKeyedDraft(tx as never, org, sale, plan, "k", "new"),
      ),
    ).rejects.toThrow("A transmitted sale cannot become a bill");
    expect((await counts(org)).expenses).toBe(0);
  });

  it("S-26 the default draft books one line; a VAT it cannot book is a card with no expense", async () => {
    const org = await newOrg();
    const ok = await storedRow(db(), org, {
      sourceUid: uid(),
      bookedVat: null,
    });
    expect(await settlePurchase(org, ok, {})).toMatchObject({
      kind: "created",
    });
    const other = await newOrg();
    const r = await storedRow(db(), other, { sourceUid: uid() });
    expect((await settlePurchase(other, r, {})).kind).toBe("flagged");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, other));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      status: DOCUMENT_FLAG_STATUS.OPEN,
    });
    expect(await counts(other)).toMatchObject({ expenses: 0, unmatched: 1 });
  });
});
