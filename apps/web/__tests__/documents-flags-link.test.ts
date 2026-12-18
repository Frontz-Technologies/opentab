import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseAttachments,
  expenseItems,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  fillOf,
  seedExpense,
  seedFlag,
  seedOrg,
  saleRow,
  sourceRecord,
  storedRow,
} from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  describeExceptions,
  ingestSourceRecord,
  isAmountLocked,
  listExceptions,
  resolveFlag,
  type AfterLink,
} from "@/lib/documents";

// "Keep mine" and "It is a duplicate" attach the record to the user's expense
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
  const withFile = {
    filePath: "org/sources/a.pdf",
    fileName: "a.pdf",
    mimeType: "application/pdf",
    fileSize: 10,
    contentSha256: SHA,
  };

  /** A user's expense and a myDATA record with other values: an amount_mismatch card. */
  async function mismatch(slug: string) {
    n++;
    const orgId = await seedOrg(db(), `${slug}-${n}`);
    const expense = await seedExpense(db(), orgId, {
      notes: "paid in cash",
      description: "mine",
    });
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ externalRef: `LK${n}`, amount: "150.00" }),
    );
    if (out.kind !== "flagged") throw new Error("expected flagged");
    await db()
      .update(inboundDocuments)
      .set(withFile)
      .where(eq(inboundDocuments.id, out.inboundDocumentId));
    return {
      orgId,
      expense,
      docId: out.inboundDocumentId,
      flagId: out.flagIds[0],
    };
  }

  /** A possible_duplicate card: the record states no number. */
  async function duplicate(slug: string) {
    n++;
    const orgId = await seedOrg(db(), `${slug}-${n}`);
    const expense = await seedExpense(db(), orgId);
    // No tax ID on the record: a possible duplicate of the expense with its number.
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ externalRef: `LD${n}`, counterpartyTaxId: undefined }),
    );
    if (out.kind !== "flagged") throw new Error("expected flagged");
    await db()
      .update(inboundDocuments)
      .set(withFile)
      .where(eq(inboundDocuments.id, out.inboundDocumentId));
    return {
      orgId,
      expense,
      docId: out.inboundDocumentId,
      flagId: out.flagIds[0],
    };
  }

  const rowOf = async (id: string) =>
    (
      await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];
  const flagOf = async (id: string) =>
    (
      await db().select().from(documentFlags).where(eq(documentFlags.id, id))
    )[0];
  const files = (expenseId: string) =>
    db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expenseId));
  const money = async (id: string) => {
    const [e] = await db().select().from(expenses).where(eq(expenses.id, id));
    const items = await db()
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, id));
    return {
      total: e.total,
      subtotal: e.subtotal,
      tax: e.taxAmount,
      description: e.description,
      notes: e.notes,
      lines: items.map((i) => [i.lineTotal, i.taxAmount]),
    };
  };

  it("AC6-1 keep mine links a myDATA record, attaches its file once, leaves the values", async () => {
    const { orgId, expense, docId, flagId } = await mismatch("l1");
    const before = await money(expense.id);

    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "resolved",
    });

    expect(await rowOf(docId)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: expense.id,
      linkMethod: "entered",
    });
    expect((await flagOf(flagId)).status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
    expect(await files(expense.id)).toHaveLength(1);
    expect(await money(expense.id)).toEqual(before);
    // AC6-10: no amount lock after keep mine
    expect(await isAmountLocked(orgId, { expenseId: expense.id })).toBe(false);
  });

  it("AC6-2 it is a duplicate links the record and dismisses the card", async () => {
    const { orgId, expense, docId, flagId } = await duplicate("l2");
    const before = await money(expense.id);

    expect(await resolveFlag(orgId, flagId, "duplicate")).toEqual({
      kind: "dismissed",
    });

    expect(await rowOf(docId)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: expense.id,
      linkMethod: "entered",
    });
    expect((await flagOf(flagId)).status).toBe(DOCUMENT_FLAG_STATUS.DISMISSED);
    expect(await files(expense.id)).toHaveLength(1);
    expect(await money(expense.id)).toEqual(before);
  });

  it("AC6-4 a second click finds nothing to do and attaches nothing twice", async () => {
    const { orgId, expense, flagId } = await mismatch("l4");
    await resolveFlag(orgId, flagId, "keep");
    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "not_found",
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
      "not_found",
      "resolved",
    ]);
    expect(await files(expense.id)).toHaveLength(1);
  });

  it("AC6-6 a failing afterLink rolls everything back and a retry works", async () => {
    const { orgId, expense, docId, flagId } = await mismatch("l6");
    const broken = vi.fn(async () => {
      throw new Error("boom");
    }) as unknown as AfterLink;
    await expect(resolveFlag(orgId, flagId, "keep", broken)).rejects.toThrow(
      "boom",
    );
    expect((await flagOf(flagId)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowOf(docId)).status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(await files(expense.id)).toHaveLength(0);

    const fixed = vi.fn(async (..._args: unknown[]) => {});
    expect(
      await resolveFlag(orgId, flagId, "keep", fixed as unknown as AfterLink),
    ).toEqual({
      kind: "resolved",
    });
    expect(fixed).toHaveBeenCalledTimes(1);
    expect(fixed.mock.calls[0][2]).toBe(expense.id);
  });

  it("AC6-7 an expense deleted before the click: nothing to do, the record stays", async () => {
    const { orgId, expense, docId, flagId } = await mismatch("l7");
    await db().delete(expenses).where(eq(expenses.id, expense.id));
    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "not_found",
    });
    expect((await rowOf(docId)).status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });

  it("AC6-8 a record linked elsewhere meanwhile: the card closes and nothing is linked", async () => {
    const { orgId, expense, docId, flagId } = await mismatch("l8");
    const other = await seedExpense(db(), orgId, {
      supplierInvoiceNumber: "OTHER",
    });
    await db()
      .update(inboundDocuments)
      .set({
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedExpenseId: other.id,
      })
      .where(eq(inboundDocuments.id, docId));

    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "not_found",
    });
    expect((await flagOf(flagId)).status).not.toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowOf(docId)).matchedExpenseId).toBe(other.id);
    expect(await files(expense.id)).toHaveLength(0);
  });

  it("AC6-9 afterLink runs for the link with the expense id", async () => {
    const { orgId, expense, flagId } = await mismatch("l9");
    const afterLink = fillOf("124.00", "24.00");
    await resolveFlag(orgId, flagId, "keep", afterLink);
    expect(afterLink).toHaveBeenCalledTimes(1);
    expect(afterLink.mock.calls[0][2]).toBe(expense.id);
  });

  it("AC6-11 a sale card only allows mark as done and never links", async () => {
    n++;
    const orgId = await seedOrg(db(), `l11-${n}`);
    const expense = await seedExpense(db(), orgId);
    const row = await saleRow(db(), orgId);
    const flag = await seedFlag(db(), orgId, {
      kind: "number_conflict",
      expenseId: expense.id,
      inboundDocumentId: row.id,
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
    expect((await rowOf(row.id)).status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
    expect((await rowOf(row.id)).matchedExpenseId).toBeNull();
  });

  it("AC6-12 a several card closes and ignores the record, never links", async () => {
    n++;
    const orgId = await seedOrg(db(), `l12-${n}`);
    const a = await seedExpense(db(), orgId);
    const b = await seedExpense(db(), orgId);
    const row = await storedRow(db(), orgId, withFile);
    const flag = await seedFlag(db(), orgId, {
      kind: "possible_duplicate",
      expenseId: a.id,
      inboundDocumentId: row.id,
      detailJson: { reason: "several", documentAmount: "124.00" },
    });
    expect(await resolveFlag(orgId, flag.id, "keep")).toEqual({
      kind: "unsupported",
    });
    expect(await resolveFlag(orgId, flag.id, "dismiss")).toEqual({
      kind: "dismissed",
    });
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      matchedExpenseId: null,
    });
    expect(await files(a.id)).toHaveLength(0);
    expect(await files(b.id)).toHaveLength(0);
  });

  it("CA-5 a review flag with no reason is refused and changes nothing", async () => {
    n++;
    const orgId = await seedOrg(db(), `ca5-${n}`);
    const expense = await seedExpense(db(), orgId);
    const row = await storedRow(db(), orgId, withFile);
    const flag = await seedFlag(db(), orgId, {
      kind: "amount_mismatch",
      expenseId: expense.id,
      inboundDocumentId: row.id,
      detailJson: { documentAmount: "150.00" },
    });
    for (const action of ["keep", "dismiss", "not_duplicate"] as const) {
      expect(await resolveFlag(orgId, flag.id, action)).toEqual({
        kind: "unsupported",
      });
    }
    expect((await flagOf(flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowOf(row.id)).status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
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

    // a flag naming another organisation's expense: no button of ours leaks it
    const other = await seedOrg(db(), `ca4x-${n}`);
    const foreign = await seedExpense(db(), other);
    await db()
      .update(documentFlags)
      .set({ expenseId: foreign.id })
      .where(and(eq(documentFlags.id, flagId)));
    const [broken] = await describeExceptions(
      orgId,
      (await listExceptions(orgId)).filter((r) => r.flagId === flagId),
    );
    expect(broken.target.expenseId).toBeNull();
    expect(broken.buttons).toEqual(["mark_done"]);
    // the server judges the same target: the shown button works
    expect(await resolveFlag(orgId, flagId, "keep")).toEqual({
      kind: "unsupported",
    });
    expect(await resolveFlag(orgId, flagId, "dismiss")).toEqual({
      kind: "dismissed",
    });
  });

  it("CA-6 a flag with no expense of its own shows only Mark as done, on the page and on the server", async () => {
    n++;
    const orgId = await seedOrg(db(), `ca6-${n}`);
    const expense = await seedExpense(db(), orgId);
    const row = await storedRow(db(), orgId, {
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: expense.id,
    });
    const flag = await seedFlag(db(), orgId, {
      kind: "amount_mismatch",
      inboundDocumentId: row.id,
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

  /** A possible_duplicate flag that names no expense, on a record already matched to one. */
  async function matchedOnly(slug: string) {
    n++;
    const orgId = await seedOrg(db(), `${slug}-${n}`);
    const expense = await seedExpense(db(), orgId);
    const row = await storedRow(db(), orgId, {
      ...withFile,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: expense.id,
    });
    const flag = await seedFlag(db(), orgId, {
      kind: "possible_duplicate",
      inboundDocumentId: row.id,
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
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: expense.id,
    });
    expect(await files(expense.id)).toHaveLength(0);
    expect(await resolveFlag(orgId, flag.id, "duplicate")).toEqual({
      kind: "not_found",
    });
  });

  it("TX-5e-10 a forged dismiss on a card that offers It is a duplicate changes nothing", async () => {
    const { orgId, expense, docId, flagId } = await duplicate("t10");
    expect(await resolveFlag(orgId, flagId, "dismiss")).toEqual({
      kind: "unsupported",
    });
    expect((await flagOf(flagId)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await rowOf(docId)).status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(await files(expense.id)).toHaveLength(0);
  });

  it("TX-5e-12 duplicate on a several card is unsupported", async () => {
    n++;
    const orgId = await seedOrg(db(), `t12-${n}`);
    const a = await seedExpense(db(), orgId);
    const row = await storedRow(db(), orgId, withFile);
    const flag = await seedFlag(db(), orgId, {
      kind: "possible_duplicate",
      expenseId: a.id,
      inboundDocumentId: row.id,
      detailJson: { reason: "several", documentAmount: "124.00" },
    });
    expect(await resolveFlag(orgId, flag.id, "duplicate")).toEqual({
      kind: "unsupported",
    });
    expect((await flagOf(flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("Mark as done on a several card never changes an expense", async () => {
    n++;
    const orgId = await seedOrg(db(), `t15-${n}`);
    const a = await seedExpense(db(), orgId);
    const b = await seedExpense(db(), orgId);
    const row = await storedRow(db(), orgId, withFile);
    const flag = await seedFlag(db(), orgId, {
      kind: "possible_duplicate",
      expenseId: a.id,
      inboundDocumentId: row.id,
      detailJson: { reason: "several", documentAmount: "124.00" },
    });
    const afterLink = vi.fn() as unknown as AfterLink;
    expect(await resolveFlag(orgId, flag.id, "dismiss", afterLink)).toEqual({
      kind: "dismissed",
    });
    expect(afterLink).not.toHaveBeenCalled();
    expect(await money(a.id)).toEqual(await money(b.id));
  });
});
