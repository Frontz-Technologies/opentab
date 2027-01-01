import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import {
  fillOf,
  seedFlag,
  seedOrg,
  saleRow,
  sourceRecord,
  storedRow,
  seedFile,
} from "./helpers/documents-fixtures";
import {
  purchaseFiles,
  purchaseLines,
  purchasesOf,
  seedBill,
  voidedByPerson,
} from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  ingestSourceRecord,
  isAmountLocked,
  type AfterLink,
} from "@/lib/inbox";
import { describeExceptions, listExceptions } from "./helpers/inbox-readers";
import { resolveFlag } from "./helpers/inbox-writers";

// "Keep mine" and "It is a duplicate" attach the record to the user's bill
// for every source and leave the user's values.

const SHA = "a".repeat(64);

describe("keep mine and it is a duplicate attach the record", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });

  let n = 0;
  // A storage key belongs to one file row, so each record gets its own.
  const withFile = async (orgId: string) => ({
    fileId: (
      await seedFile(db(), orgId, { sha256: SHA, originalName: "a.pdf" })
    ).id,
  });

  /** A user's bill and a myDATA record with other values: an amount_mismatch card. */
  async function mismatch(slug: string) {
    n++;
    const orgId = await seedOrg(db(), `${slug}-${n}`);
    const expense = await seedBill(db(), orgId, {
      notes: "paid in cash",
      internalNotes: "mine",
    });
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ externalRef: `LK${n}`, amount: "150.00" }),
    );
    if (out.kind !== "flagged") throw new Error("expected flagged");
    await db()
      .update(inboxItems)
      .set(await withFile(orgId))
      .where(eq(inboxItems.id, out.inboxItemId));
    return {
      orgId,
      expense,
      docId: out.inboxItemId,
      flagId: out.flagIds[0],
    };
  }

  /** A possible_duplicate card: the record states no number. */
  async function duplicate(slug: string) {
    n++;
    const orgId = await seedOrg(db(), `${slug}-${n}`);
    const expense = await seedBill(db(), orgId);
    // No tax ID on the record: a possible duplicate of the bill with its number.
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ externalRef: `LD${n}`, counterpartyTaxId: undefined }),
    );
    if (out.kind !== "flagged") throw new Error("expected flagged");
    await db()
      .update(inboxItems)
      .set(await withFile(orgId))
      .where(eq(inboxItems.id, out.inboxItemId));
    return {
      orgId,
      expense,
      docId: out.inboxItemId,
      flagId: out.flagIds[0],
    };
  }

  const rowOf = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];
  const flagOf = async (id: string) =>
    (
      await db().select().from(documentFlags).where(eq(documentFlags.id, id))
    )[0];
  const files = (documentId: string) => purchaseFiles(db(), documentId);
  const money = async (orgId: string, id: string) => {
    const bill = (await purchasesOf(db(), orgId)).find((b) => b.id === id)!;
    const lines = await purchaseLines(db(), id);
    return {
      total: bill.total,
      subtotal: bill.subtotal,
      tax: bill.taxAmount,
      notes: bill.notes,
      internalNotes: bill.internalNotes,
      lines: lines.map((l) => [l.netAmount, l.taxAmount]),
    };
  };

  it("AC6-1 keep mine links a myDATA record, attaches its file once, leaves the values", async () => {
    const { orgId, expense, docId, flagId } = await mismatch("l1");
    const before = await money(orgId, expense.id);

    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "resolved",
    });

    expect(await rowOf(docId)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: expense.id,
      linkMethod: "entered",
    });
    expect((await flagOf(flagId)).status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
    expect(await files(expense.id)).toHaveLength(1);
    expect(await money(orgId, expense.id)).toEqual(before);
    // AC6-10: no amount lock after keep mine
    expect(await isAmountLocked(orgId, expense.id, db())).toBe(false);
  });

  it("AC6-2 it is a duplicate links the record and dismisses the card", async () => {
    const { orgId, expense, docId, flagId } = await duplicate("l2");
    const before = await money(orgId, expense.id);

    expect(await resolveFlag(orgId, flagId, "duplicate")).toEqual({
      kind: "dismissed",
    });

    expect(await rowOf(docId)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: expense.id,
      linkMethod: "entered",
    });
    expect((await flagOf(flagId)).status).toBe(DOCUMENT_FLAG_STATUS.DISMISSED);
    expect(await files(expense.id)).toHaveLength(1);
    expect(await money(orgId, expense.id)).toEqual(before);
  });

  it("AC6-4 a second click finds nothing to do and attaches nothing twice", async () => {
    const { orgId, expense, flagId } = await mismatch("l4");
    await resolveFlag(orgId, flagId, "keep");
    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "unsupported",
      reason: "already_settled",
    });
    expect(await files(expense.id)).toHaveLength(1);
  });

  it("AC6-5 two clicks started together: one wins", async () => {
    const { orgId, expense, flagId } = await mismatch("l5");
    const results = await Promise.all([
      resolveFlag(orgId, flagId, "keep"),
      resolveFlag(orgId, flagId, "keep"),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual([
      "resolved",
      "unsupported",
    ]);
    expect(await files(expense.id)).toHaveLength(1);
  });

  it("AC6-6 a failing afterLink rolls everything back and a retry works", async () => {
    const { orgId, expense, docId, flagId } = await mismatch("l6");
    const broken: AfterLink = {
      prepare: () => {
        throw new Error("boom");
      },
    };
    await expect(resolveFlag(orgId, flagId, "keep", broken)).rejects.toThrow(
      "boom",
    );
    expect((await flagOf(flagId)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowOf(docId)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(await files(expense.id)).toHaveLength(0);

    const fixed = { prepare: vi.fn(() => null) };
    expect(await resolveFlag(orgId, flagId, "keep", fixed)).toEqual({
      kind: "resolved",
    });
    expect(fixed.prepare).toHaveBeenCalledTimes(1);
    expect(fixed.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ id: docId }),
    );
  });

  it("AC6-7 a bill voided before the click: nothing to do, the record stays", async () => {
    const { orgId, expense, docId, flagId } = await mismatch("l7");
    await voidedByPerson(db(), orgId, expense.id);
    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "unsupported",
      reason: "already_settled",
    });
    expect((await rowOf(docId)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(await files(expense.id)).toHaveLength(0);
  });

  it("AC6-8 a record linked elsewhere meanwhile: the card closes and nothing is linked", async () => {
    const { orgId, expense, docId, flagId } = await mismatch("l8");
    const other = await seedBill(db(), orgId, {
      supplierInvoiceNumber: "OTHER",
    });
    await db()
      .update(inboxItems)
      .set({
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: other.id,
      })
      .where(eq(inboxItems.id, docId));

    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "changed",
    });
    expect((await flagOf(flagId)).status).not.toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowOf(docId)).documentId).toBe(other.id);
    expect(await files(expense.id)).toHaveLength(0);
  });

  it("AC6-9 the fill runs for the linked record", async () => {
    const { orgId, docId, flagId } = await mismatch("l9");
    const afterLink = fillOf("124.00", "24.00");
    await resolveFlag(orgId, flagId, "keep", afterLink);
    expect(afterLink.prepare).toHaveBeenCalledTimes(1);
    expect(afterLink.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ id: docId }),
    );
  });

  it("AC6-11 a sale card only allows mark as done and never links", async () => {
    n++;
    const orgId = await seedOrg(db(), `l11-${n}`);
    const expense = await seedBill(db(), orgId);
    const row = await saleRow(db(), orgId);
    const flag = await seedFlag(db(), orgId, {
      kind: "number_conflict",
      documentId: expense.id,
      inboxItemId: row.id,
      detailJson: { reason: "values_differ", documentAmount: "1.00" },
    });
    for (const action of ["keep", "not_duplicate", "use_source"] as const) {
      expect(await resolveFlag(orgId, flag.id, action)).toEqual({
        kind: "unsupported",
      });
    }
    expect((await flagOf(flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect(await resolveFlag(orgId, flag.id, "dismiss")).toEqual({
      kind: "dismissed",
    });
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.IGNORED);
    expect((await rowOf(row.id)).documentId).toBeNull();
  });

  it("AC6-12 a several card closes and ignores the record, never links", async () => {
    n++;
    const orgId = await seedOrg(db(), `l12-${n}`);
    const a = await seedBill(db(), orgId);
    const b = await seedBill(db(), orgId);
    const row = await storedRow(db(), orgId, await withFile(orgId));
    const flag = await seedFlag(db(), orgId, {
      kind: "possible_duplicate",
      documentId: a.id,
      inboxItemId: row.id,
      detailJson: { reason: "several", documentAmount: "124.00" },
    });
    expect(await resolveFlag(orgId, flag.id, "keep")).toEqual({
      kind: "unsupported",
    });
    expect(await resolveFlag(orgId, flag.id, "dismiss")).toEqual({
      kind: "dismissed",
    });
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.IGNORED,
      documentId: null,
    });
    expect(await files(a.id)).toHaveLength(0);
    expect(await files(b.id)).toHaveLength(0);
  });

  it("CA-5 a review flag with no reason is refused and changes nothing", async () => {
    n++;
    const orgId = await seedOrg(db(), `ca5-${n}`);
    const expense = await seedBill(db(), orgId);
    const row = await storedRow(db(), orgId, await withFile(orgId));
    const flag = await seedFlag(db(), orgId, {
      kind: "amount_mismatch",
      documentId: expense.id,
      inboxItemId: row.id,
      detailJson: { documentAmount: "150.00" },
    });
    for (const action of ["keep", "dismiss", "not_duplicate"] as const) {
      expect(await resolveFlag(orgId, flag.id, action)).toEqual({
        kind: "unsupported",
      });
    }
    expect((await flagOf(flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    // the page renders the card with no buttons instead of crashing
    const rows = (await listExceptions(orgId)).filter(
      (r) => r.flagId === flag.id,
    );
    const [view] = await describeExceptions(orgId, rows);
    expect(view.buttons).toEqual([]);
  });

  it("CA-4 the card's buttons come from the table and its target is the checked one", async () => {
    const { orgId, expense, flagId } = await mismatch("ca4");
    const rows = (await listExceptions(orgId)).filter(
      (r) => r.flagId === flagId,
    );
    const [view] = await describeExceptions(orgId, rows);
    expect(view.buttons).toContain("keep_mine");
    expect(view.target.expenseId).toBe(expense.id);
  });

  it("CA-6 a flag with no bill of its own shows only Mark as done, on the page and on the server", async () => {
    n++;
    const orgId = await seedOrg(db(), `ca6-${n}`);
    const expense = await seedBill(db(), orgId);
    const row = await storedRow(db(), orgId, {
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: expense.id,
    });
    const flag = await seedFlag(db(), orgId, {
      kind: "amount_mismatch",
      inboxItemId: row.id,
      detailJson: { reason: "values_differ", documentAmount: "150.00" },
    });
    const [view] = await describeExceptions(
      orgId,
      (await listExceptions(orgId)).filter((r) => r.flagId === flag.id),
    );
    expect(view.target.expenseId).toBe(expense.id);
    expect(view.buttons).toEqual(["mark_done"]);
    expect(await resolveFlag(orgId, flag.id, "keep")).toEqual({
      kind: "unsupported",
    });
  });

  /** A possible_duplicate flag that names no bill, on a record already matched to one. */
  async function matchedOnly(slug: string) {
    n++;
    const orgId = await seedOrg(db(), `${slug}-${n}`);
    const expense = await seedBill(db(), orgId);
    const row = await storedRow(db(), orgId, {
      ...(await withFile(orgId)),
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: expense.id,
    });
    const flag = await seedFlag(db(), orgId, {
      kind: "possible_duplicate",
      inboxItemId: row.id,
      detailJson: { reason: "values_differ", documentAmount: "124.00" },
    });
    return { orgId, expense, row, flag };
  }

  it("TX-5e-8 a card that targets only the row's match offers Mark as done, not Not a duplicate", async () => {
    const { orgId, flag } = await matchedOnly("t8");
    const [view] = await describeExceptions(
      orgId,
      (await listExceptions(orgId)).filter((r) => r.flagId === flag.id),
    );
    expect(view.buttons).toEqual(["mark_done"]);
    expect(await resolveFlag(orgId, flag.id, "not_duplicate")).toEqual({
      kind: "unsupported",
    });
    expect((await flagOf(flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("TX-5e-13 Mark as done closes the card and links nothing", async () => {
    const { orgId, expense, row, flag } = await matchedOnly("t13");
    expect(await resolveFlag(orgId, flag.id, "dismiss")).toEqual({
      kind: "dismissed",
    });
    expect((await flagOf(flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.DISMISSED);
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: expense.id,
    });
    expect(await files(expense.id)).toHaveLength(0);
    expect(await resolveFlag(orgId, flag.id, "duplicate")).toEqual({
      kind: "unsupported",
      reason: "already_settled",
    });
  });

  it("TX-5e-10 a forged dismiss on a card that offers It is a duplicate changes nothing", async () => {
    const { orgId, expense, docId, flagId } = await duplicate("t10");
    expect(await resolveFlag(orgId, flagId, "dismiss")).toEqual({
      kind: "unsupported",
    });
    expect((await flagOf(flagId)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowOf(docId)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(await files(expense.id)).toHaveLength(0);
  });

  it("TX-5e-12 duplicate on a several card is unsupported", async () => {
    n++;
    const orgId = await seedOrg(db(), `t12-${n}`);
    const a = await seedBill(db(), orgId);
    const row = await storedRow(db(), orgId, await withFile(orgId));
    const flag = await seedFlag(db(), orgId, {
      kind: "possible_duplicate",
      documentId: a.id,
      inboxItemId: row.id,
      detailJson: { reason: "several", documentAmount: "124.00" },
    });
    expect(await resolveFlag(orgId, flag.id, "duplicate")).toEqual({
      kind: "unsupported",
    });
    expect((await flagOf(flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("Mark as done on a several card never changes a bill", async () => {
    n++;
    const orgId = await seedOrg(db(), `t15-${n}`);
    const a = await seedBill(db(), orgId);
    const b = await seedBill(db(), orgId);
    const row = await storedRow(db(), orgId, await withFile(orgId));
    const flag = await seedFlag(db(), orgId, {
      kind: "possible_duplicate",
      documentId: a.id,
      inboxItemId: row.id,
      detailJson: { reason: "several", documentAmount: "124.00" },
    });
    const afterLink = { prepare: vi.fn(() => null) };
    expect(await resolveFlag(orgId, flag.id, "dismiss", afterLink)).toEqual({
      kind: "dismissed",
    });
    expect(afterLink.prepare).not.toHaveBeenCalled();
    expect(await money(orgId, a.id)).toEqual(await money(orgId, b.id));
  });
});
