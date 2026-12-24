import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseAttachments,
  expenses,
  inboundDocuments,
  jobOutbox,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import {
  planFor,
  seedExpense,
  seedOrg,
  storedRow,
} from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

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
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import {
  listExceptions,
  resolveFlag,
  raiseAmountMismatch,
  describeExceptions,
} from "@/lib/documents";
import { canFillMissingVat, type AfterLink } from "@/lib/documents/missing-vat";
import { openFlagId } from "@/lib/documents/open-flag";
import { isAmountLocked } from "@/lib/documents/amount-lock";
import { settlePurchase } from "@/lib/documents/settle-purchase";
import { createExpenseFromSourceRecord } from "@/lib/documents/draft-source-record";

describe("suggested_match card", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const newOrg = () => seedOrg(db(), `suggest-${(n += 1)}-${randomUUID()}`);

  /** The older expense: number A-77, 90.00, three days before the record. */
  const older = (org: string) =>
    seedExpense(db(), org, {
      supplierInvoiceNumber: "A-77",
      expenseDate: "2026-03-07",
      total: "90.00",
      subtotal: "90.00",
      taxAmount: "0.00",
    });

  /** A received record with no number and a file, 90.00. */
  const arriving = (
    org: string,
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) =>
    storedRow(db(), org, {
      sourceUid: `UID-${(n += 1)}`,
      documentNumber: "",
      documentNumberNormalized: "",
      amount: "90.00",
      bookedVat: null,
      filePath: "org/sources/file.pdf",
      fileName: "file.pdf",
      mimeType: "application/pdf",
      fileSize: 10,
      contentSha256: "a".repeat(64),
      ...over,
    });

  const settle = (
    org: string,
    row: InboundDocument,
    afterInsert?: Parameters<typeof planFor>[4] extends infer O
      ? O extends { afterInsert?: infer A }
        ? A
        : never
      : never,
  ) =>
    settlePurchase(org, row, {
      prepare: async () =>
        planFor(dbHolder.current, org, "90.00", "0.00", {
          trusted: true,
          number: "",
          afterInsert,
        }),
    });

  const flagsOf = (org: string) =>
    db().select().from(documentFlags).where(eq(documentFlags.orgId, org));
  const expensesOf = (org: string) =>
    db().select().from(expenses).where(eq(expenses.orgId, org));
  const reread = async (id: string) =>
    (
      await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];

  /** Books the draft and its card: `{ older, draft, row, flag }`. */
  async function seedSuggestion(org: string) {
    const o = await older(org);
    const row = await arriving(org);
    const out = await settle(org, row);
    if (out.kind !== "created") throw new Error(`not booked: ${out.kind}`);
    const [flag] = await flagsOf(org);
    const [draft] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, out.expenseId));
    return { older: o, draft, row, flag };
  }

  it("SG-4 books the draft and raises one card in the same write", async () => {
    const org = await newOrg();
    const { older: o, draft, row, flag } = await seedSuggestion(org);
    expect(await expensesOf(org)).toHaveLength(2);
    expect(await flagsOf(org)).toHaveLength(1);
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
      status: DOCUMENT_FLAG_STATUS.OPEN,
      expenseId: draft.id,
      relatedExpenseId: o.id,
      inboundDocumentId: row.id,
    });
    expect(flag.detailJson).toMatchObject({
      reason: "suggested",
      draftUpdatedAt: draft.updatedAt.toISOString(),
    });
    const stored = await reread(row.id);
    expect(stored).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: draft.id,
    });
  });

  it("SG-4 the card counts as an open flag in the exceptions list", async () => {
    const org = await newOrg();
    const { flag } = await seedSuggestion(org);
    const rows = (await listExceptions(org)).filter(
      (r) => r.kind === "open_flag",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      flagId: flag.id,
      flagKind: "suggested_match",
      relatedExpenseId: flag.relatedExpenseId,
    });
  });

  it("SG-4b a draft that already has an amount_mismatch card gets no second card", async () => {
    const org = await newOrg();
    await older(org);
    const row = await arriving(org);
    const out = await settle(org, row, async (tx, expense) => {
      await raiseAmountMismatch(tx, org, {
        expenseId: expense.id,
        inboundDocumentId: row.id,
        documentAmount: "90.00",
        canonicalAmount: expense.total,
        reason: "lines_differ",
      });
    });
    expect(out.kind).toBe("created");
    expect((await flagsOf(org)).map((f) => f.kind)).toEqual([
      "amount_mismatch",
    ]);
  });

  it("SG-5 a rerun and a second ingest of the record leave two expenses and one card", async () => {
    const org = await newOrg();
    const { row } = await seedSuggestion(org);
    expect((await settle(org, row)).kind).toBe("duplicate");
    expect(await expensesOf(org)).toHaveLength(2);
    expect(await flagsOf(org)).toHaveLength(1);
  });

  it("SG-6 a second MARK of the same UID links to the draft with no new card", async () => {
    const org = await newOrg();
    const { row, draft } = await seedSuggestion(org);
    const again = await arriving(org, { sourceUid: row.sourceUid });
    const out = await settle(org, again);
    expect(out).toMatchObject({ kind: "linked", expenseId: draft.id });
    expect(await expensesOf(org)).toHaveLength(2);
    expect(await flagsOf(org)).toHaveLength(1);
  });

  it("SG-7 'Create expense' by hand on a mail file books and raises the card; an unread file does not", async () => {
    const org = await newOrg();
    await older(org);
    const row = await arriving(org, { source: "mailbox", sourceUid: null });
    const created = await createExpenseFromSourceRecord(org, row.id);
    expect(created.kind).toBe("created");
    expect((await flagsOf(org)).map((f) => f.kind)).toEqual([
      "suggested_match",
    ]);

    const other = await newOrg();
    await older(other);
    const unread = await arriving(other, {
      source: "mailbox",
      sourceUid: null,
      issueDate: null,
      amount: null,
    });
    await createExpenseFromSourceRecord(other, unread.id);
    expect(await flagsOf(other)).toHaveLength(0);
  });

  it("SG-8 a failing afterInsert leaves no draft, no card, and the record unmatched", async () => {
    const org = await newOrg();
    await older(org);
    const row = await arriving(org);
    await expect(
      settle(org, row, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await expensesOf(org)).toHaveLength(1);
    expect(await flagsOf(org)).toHaveLength(0);
    expect((await reread(row.id)).status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
  });

  it("SG-8b an older expense deleted before the card is raised: the draft books, no card", async () => {
    const org = await newOrg();
    const o = await older(org);
    const row = await arriving(org);
    const out = await settle(org, row, async (tx) => {
      await tx.delete(expenses).where(eq(expenses.id, o.id));
    });
    expect(out.kind).toBe("created");
    expect(await expensesOf(org)).toHaveLength(1);
    expect(await flagsOf(org)).toHaveLength(0);
  });

  it("SG-9 Same document links the record to the older expense and removes the draft", async () => {
    const org = await newOrg();
    const { older: o, draft, row, flag } = await seedSuggestion(org);
    const before = (await expensesOf(org)).find((e) => e.id === o.id)!;

    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "resolved",
    });

    expect(await reread(row.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: o.id,
      linkMethod: INBOUND_DOCUMENT_LINK_METHOD.ENTERED,
    });
    const files = await db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, o.id));
    expect(files).toHaveLength(1);
    expect(files[0].filePath).toBe("org/sources/file.pdf");
    expect(await expensesOf(org)).toHaveLength(1);
    expect((await expensesOf(org))[0]).toMatchObject({
      id: o.id,
      total: before.total,
      subtotal: before.subtotal,
      taxAmount: before.taxAmount,
    });
    expect(await flagsOf(org)).toHaveLength(0);
    expect(await isAmountLocked(org, { expenseId: o.id })).toBe(false);
    expect(await db().select().from(jobOutbox)).toHaveLength(0);
    expect(
      await db().select().from(expenses).where(eq(expenses.id, draft.id)),
    ).toHaveLength(0);
  });

  it("SG-19 a draft with a second record is not edited: every record moves to the older expense", async () => {
    const org = await newOrg();
    const { older: o, draft, row, flag } = await seedSuggestion(org);
    const sibling = await arriving(org, {
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: draft.id,
      filePath: "org/sources/second.pdf",
      fileName: "second.pdf",
      contentSha256: "b".repeat(64),
    });
    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "resolved",
    });
    for (const id of [row.id, sibling.id]) {
      expect(await reread(id)).toMatchObject({
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedExpenseId: o.id,
        linkMethod: INBOUND_DOCUMENT_LINK_METHOD.ENTERED,
      });
    }
    const files = await db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, o.id));
    expect(files).toHaveLength(2);
    expect(await expensesOf(org)).toHaveLength(1);
  });

  describe("the older expense's missing VAT", () => {
    const run = async (edited: boolean) => {
      const org = await newOrg();
      const o = await seedExpense(db(), org, {
        supplierInvoiceNumber: "A-77",
        expenseDate: "2026-03-07",
        total: "90.00",
        subtotal: "90.00",
        taxAmount: "0.00",
        taxRate: "0.00",
      });
      const row = await arriving(org);
      const out = await settle(org, row);
      if (out.kind !== "created") throw new Error(out.kind);
      const [flag] = await flagsOf(org);
      if (edited) {
        await db()
          .update(expenses)
          .set({ updatedAt: new Date(Date.now() + 60_000) })
          .where(eq(expenses.id, o.id));
      }
      const fill: AfterLink = async (tx, _row, id) => {
        const [e] = await tx.select().from(expenses).where(eq(expenses.id, id));
        if (await canFillMissingVat(tx, org, e)) {
          await tx
            .update(expenses)
            .set({ taxAmount: "30.00" })
            .where(eq(expenses.id, id));
        }
      };
      await resolveFlag(org, flag.id, "same_document", fill);
      return (await expensesOf(org)).find((e) => e.id === o.id)!;
    };

    it("SG-20 an untouched older expense gets the record's VAT", async () => {
      expect((await run(false)).taxAmount).toBe("30.00");
    });

    it("SG-20 an edited older expense keeps its own", async () => {
      expect((await run(true)).taxAmount).toBe("0.00");
    });
  });

  it("SG-21 the card names an older expense whose invoice number is empty by its own number", async () => {
    const org = await newOrg();
    const o = await seedExpense(db(), org, {
      supplierInvoiceNumber: "",
      expenseNumber: "EXP-LABEL-1",
      expenseDate: "2026-03-07",
      total: "90.00",
      subtotal: "90.00",
      taxAmount: "0.00",
    });
    const row = await arriving(org);
    await settle(org, row);
    const view = (
      await describeExceptions(org, await listExceptions(org))
    ).find((v) => v.flagKind === "suggested_match");
    expect(view?.related?.number).toBe("EXP-LABEL-1");
    expect(o.id).toBeTruthy();
  });

  it("SG-18 cards about the draft, open or handled, move to the older expense instead of vanishing", async () => {
    const org = await newOrg();
    const { older: o, draft, row, flag } = await seedSuggestion(org);
    const other = await arriving(org);
    const third = await seedExpense(db(), org);
    await db()
      .insert(documentFlags)
      .values([
        {
          orgId: org,
          kind: DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE,
          status: DOCUMENT_FLAG_STATUS.DISMISSED,
          expenseId: draft.id,
          inboundDocumentId: row.id,
        },
        {
          orgId: org,
          kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
          expenseId: third.id,
          relatedExpenseId: draft.id,
          inboundDocumentId: other.id,
        },
      ]);
    expect((await resolveFlag(org, flag.id, "same_document")).kind).toBe(
      "resolved",
    );
    const left = await flagsOf(org);
    expect(left).toHaveLength(2);
    expect(left.find((f) => f.kind === "cancelled_in_source")?.status).toBe(
      DOCUMENT_FLAG_STATUS.DISMISSED,
    );
    expect(left.find((f) => f.kind === "cancelled_in_source")?.expenseId).toBe(
      o.id,
    );
    expect(left.find((f) => f.kind === "suggested_match")).toMatchObject({
      relatedExpenseId: o.id,
    });
  });

  it("SG-10 an edited draft is not removed; Different still works", async () => {
    const org = await newOrg();
    const { draft, flag } = await seedSuggestion(org);
    await db()
      .update(expenses)
      .set({ updatedAt: new Date(draft.updatedAt.getTime() + 5000) })
      .where(eq(expenses.id, draft.id));

    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "unsupported",
      reason: "draft_edited",
    });
    expect(await expensesOf(org)).toHaveLength(2);
    expect((await flagsOf(org))[0].status).toBe(DOCUMENT_FLAG_STATUS.OPEN);

    expect(await resolveFlag(org, flag.id, "different")).toEqual({
      kind: "dismissed",
    });
  });

  it("SG-10 a user's own attachment makes the draft touched", async () => {
    const org = await newOrg();
    const one = await seedSuggestion(org);
    await db()
      .insert(expenseAttachments)
      .values({
        expenseId: one.draft.id,
        filePath: "org/own.pdf",
        fileName: "own.pdf",
        mimeType: "application/pdf",
        fileSize: 1,
        fileHash: "b".repeat(64),
      });
    expect(await resolveFlag(org, one.flag.id, "same_document")).toMatchObject({
      kind: "unsupported",
      reason: "draft_edited",
    });
  });

  it("SG-10 category, description and notes filled by the engine do not count as an edit", async () => {
    const org = await newOrg();
    const { draft, flag } = await seedSuggestion(org);
    await db()
      .update(expenses)
      .set({
        description: "Filled by the engine",
        notes: "Withholding 10%",
        updatedAt: draft.updatedAt,
      })
      .where(eq(expenses.id, draft.id));
    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "resolved",
    });
  });

  it("SG-11 Different closes the card; the draft and its link stay, and a rerun never raises it again", async () => {
    const org = await newOrg();
    const { draft, row, flag } = await seedSuggestion(org);
    expect(await resolveFlag(org, flag.id, "different")).toEqual({
      kind: "dismissed",
    });
    expect((await flagsOf(org))[0].status).toBe(DOCUMENT_FLAG_STATUS.DISMISSED);
    expect(await expensesOf(org)).toHaveLength(2);
    expect((await reread(row.id)).matchedExpenseId).toBe(draft.id);
    expect((await settle(org, row)).kind).toBe("duplicate");
    expect(await flagsOf(org)).toHaveLength(1);
  });

  it("SG-12 pressing Same document twice: the second is not_found", async () => {
    const org = await newOrg();
    const { flag } = await seedSuggestion(org);
    expect((await resolveFlag(org, flag.id, "same_document")).kind).toBe(
      "resolved",
    );
    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "not_found",
    });
    expect(await resolveFlag(org, flag.id, "different")).toEqual({
      kind: "not_found",
    });
  });

  it("SG-13 deleting the older expense removes the card", async () => {
    const org = await newOrg();
    const { older: o } = await seedSuggestion(org);
    await db().delete(expenses).where(eq(expenses.id, o.id));
    expect(await flagsOf(org)).toHaveLength(0);
  });

  it("SG-14 another organisation cannot settle the card", async () => {
    const org = await newOrg();
    const other = await newOrg();
    const { flag } = await seedSuggestion(org);
    expect(await resolveFlag(other, flag.id, "same_document")).toEqual({
      kind: "not_found",
    });
    expect(await resolveFlag(other, flag.id, "different")).toEqual({
      kind: "not_found",
    });
    expect(await expensesOf(org)).toHaveLength(2);
    expect((await flagsOf(org))[0].status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("SG-17 no other action runs on a suggestion card", async () => {
    const org = await newOrg();
    const { flag } = await seedSuggestion(org);
    for (const action of ["keep", "dismiss", "not_duplicate"] as const) {
      expect(await resolveFlag(org, flag.id, action)).toEqual({
        kind: "unsupported",
      });
    }
    expect(await expensesOf(org)).toHaveLength(2);
  });

  it("OF-1 a second open card of a kind on one record cannot be inserted; a handled one does not block", async () => {
    const org = await newOrg();
    const row = await arriving(org);
    const values = {
      orgId: org,
      kind: DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
      inboundDocumentId: row.id,
    };
    const insert = () => db().insert(documentFlags).values(values);
    const [first] = await insert().returning({ id: documentFlags.id });
    await expect(insert()).rejects.toThrow();
    expect(await insert().onConflictDoNothing().returning()).toEqual([]);
    expect(await openFlagId(db(), org, row.id, values.kind)).toBe(first.id);
    await db()
      .update(documentFlags)
      .set({ status: DOCUMENT_FLAG_STATUS.DISMISSED })
      .where(eq(documentFlags.id, first.id));
    expect(await insert().onConflictDoNothing().returning()).toHaveLength(1);
  });
});
