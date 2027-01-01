import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documentAttachments,
  documents,
  files,
  inboxItems,
  jobOutbox,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import {
  readFor,
  fillOf,
  seedFlag,
  seedOrg,
  storedRow,
  seedFile,
} from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/inbox/amount-mismatch", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/inbox/amount-mismatch")>();
  return {
    ...actual,
    raiseAmountMismatch: vi.fn(actual.raiseAmountMismatch),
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { editedByPerson, purchasesOf, seedBill } from "./helpers/purchase-view";
import { attachFile, voidBill } from "@/lib/books";
import { lockingSource, raiseAmountMismatch } from "@/lib/inbox";
import { listExceptions, describeExceptions } from "./helpers/inbox-readers";
import { openFlagId } from "@/lib/inbox/open-flag";
import { settlePurchase } from "@/lib/inbox/settle-purchase";
import { resolveFlag, createBillFromRecord } from "./helpers/inbox-writers";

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

  /** The older bill: number A-77, 90.00, three days before the record. */
  const older = (org: string) =>
    seedBill(db(), org, {
      supplierInvoiceNumber: "A-77",
      expenseDate: "2026-03-07",
      total: "90.00",
      subtotal: "90.00",
      taxAmount: "0.00",
    });

  /** A received record with no number and a file, 90.00. */
  const arriving = async (
    org: string,
    over: Partial<typeof inboxItems.$inferInsert> = {},
  ) =>
    storedRow(db(), org, {
      sourceUid: `UID-${(n += 1)}`,
      documentNumber: "",
      documentNumberNormalized: "",
      amount: "90.00",
      bookedVat: null,
      fileId: (await seedFile(db(), org)).id,
      ...over,
    });

  /** `inBooking` runs in the draft's transaction, before its card is raised. */
  const settle = (
    org: string,
    row: InboxItem,
    inBooking?: (
      tx: Parameters<typeof raiseAmountMismatch>[0],
      draft: { id: string; total: string },
    ) => Promise<void>,
  ) => {
    if (inBooking) {
      vi.mocked(raiseAmountMismatch).mockImplementationOnce(
        async (tx, _org, { documentId, canonicalAmount }) => {
          await inBooking(tx, { id: documentId!, total: canonicalAmount! });
          return { id: "", created: false };
        },
      );
    }
    return settlePurchase(org, row, {
      prepare: async () => ({
        ...(await readFor(dbHolder.current, org, "90.00", "0.00", {
          number: "",
        })),
        mismatch: !!inBooking,
      }),
    });
  };

  const flagsOf = (org: string) =>
    db().select().from(documentFlags).where(eq(documentFlags.orgId, org));
  const billsOf = (org: string) => purchasesOf(db(), org);
  /** The bills that count: a merged one is void. */
  const liveOf = async (org: string) =>
    (await billsOf(org)).filter((b) => b.status !== "void");
  const billOf = async (org: string, id: string) =>
    (await billsOf(org)).find((b) => b.id === id)!;
  const filesOf = (documentId: string) =>
    db()
      .select()
      .from(documentAttachments)
      .where(eq(documentAttachments.documentId, documentId));
  const reread = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

  /** Books the draft and its card: `{ older, draft, row, flag }`. */
  async function seedSuggestion(org: string) {
    const o = await older(org);
    const row = await arriving(org);
    const out = await settle(org, row);
    if (out.kind !== "created") throw new Error(`not booked: ${out.kind}`);
    const [flag] = await flagsOf(org);
    const draft = await billOf(org, out.expenseId);
    return { older: o, draft, row, flag };
  }

  it("SG-4 books the draft and raises one card in the same write", async () => {
    const org = await newOrg();
    const { older: o, draft, row, flag } = await seedSuggestion(org);
    expect(await billsOf(org)).toHaveLength(2);
    expect(await flagsOf(org)).toHaveLength(1);
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
      status: DOCUMENT_FLAG_STATUS.OPEN,
      documentId: draft.id,
      relatedDocumentId: o.id,
      inboxItemId: row.id,
    });
    expect(flag.detailJson).toMatchObject({ reason: "suggested" });
    const stored = await reread(row.id);
    expect(stored).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: draft.id,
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
      relatedDocumentId: flag.relatedDocumentId,
    });
  });

  it("SG-4b a draft that already has an amount_mismatch card gets no second card", async () => {
    const org = await newOrg();
    await older(org);
    const row = await arriving(org);
    const out = await settle(org, row, async (tx, expense) => {
      await raiseAmountMismatch(tx, org, {
        documentId: expense.id,
        inboxItemId: row.id,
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

  it("SG-5 a rerun and a second ingest of the record leave two bills and one card", async () => {
    const org = await newOrg();
    const { row } = await seedSuggestion(org);
    expect((await settle(org, row)).kind).toBe("duplicate");
    expect(await billsOf(org)).toHaveLength(2);
    expect(await flagsOf(org)).toHaveLength(1);
  });

  it("SG-6 a second MARK of the same UID links to the draft with no new card", async () => {
    const org = await newOrg();
    const { row, draft } = await seedSuggestion(org);
    const again = await arriving(org, { sourceUid: row.sourceUid });
    const out = await settle(org, again);
    expect(out).toMatchObject({ kind: "linked", expenseId: draft.id });
    expect(await billsOf(org)).toHaveLength(2);
    expect(await flagsOf(org)).toHaveLength(1);
  });

  it("SG-7 'Create expense' by hand on a mail file books and raises the card; an unread file does not", async () => {
    const org = await newOrg();
    await older(org);
    const row = await arriving(org, { source: "mailbox", sourceUid: null });
    const created = await createBillFromRecord(org, row.id);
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
    await createBillFromRecord(other, unread.id);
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
    expect(await billsOf(org)).toHaveLength(1);
    expect(await flagsOf(org)).toHaveLength(0);
    expect((await reread(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("SG-8b an older bill voided before the card is raised: the draft books, no card", async () => {
    const org = await newOrg();
    const o = await older(org);
    const row = await arriving(org);
    const out = await settle(org, row, async (tx) => {
      await voidBill(tx as never, {
        orgId: org,
        documentId: o.id,
        withPayment: false,
      });
    });
    expect(out.kind).toBe("created");
    expect(await liveOf(org)).toHaveLength(1);
    expect(await flagsOf(org)).toHaveLength(0);
  });

  it("SG-9 Same document links the record to the older bill and voids the new one", async () => {
    const org = await newOrg();
    const { older: o, draft, row, flag } = await seedSuggestion(org);
    const before = await billOf(org, o.id);

    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "resolved",
    });

    expect(await reread(row.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: o.id,
    });
    expect(await filesOf(o.id)).toHaveLength(1);
    expect(await liveOf(org)).toMatchObject([
      {
        id: o.id,
        total: before.total,
        subtotal: before.subtotal,
        taxAmount: before.taxAmount,
      },
    ]);
    expect(await billOf(org, draft.id)).toMatchObject({
      status: "void",
      voidReason: "duplicate",
    });
    expect((await flagsOf(org)).map((f) => f.status)).toEqual([
      DOCUMENT_FLAG_STATUS.RESOLVED,
    ]);
    expect(await lockingSource(org, o.id, db())).toBe("mydata_received");
    expect(await db().select().from(jobOutbox)).toHaveLength(0);
  });

  it("SG-19 a draft with a second record is not edited: every record moves to the older bill", async () => {
    const org = await newOrg();
    const { older: o, draft, row, flag } = await seedSuggestion(org);
    const sibling = await arriving(org, {
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: draft.id,
    });
    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "resolved",
    });
    for (const id of [row.id, sibling.id]) {
      expect(await reread(id)).toMatchObject({
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: o.id,
      });
    }
    // The second record was seeded as linked, so only the first had a file.
    expect(await filesOf(o.id)).toHaveLength(1);
    expect(await liveOf(org)).toHaveLength(1);
  });

  describe("the older bill's missing VAT", () => {
    const run = async (edited: boolean) => {
      const org = await newOrg();
      const o = await older(org);
      const row = await arriving(org);
      const out = await settle(org, row);
      if (out.kind !== "created") throw new Error(out.kind);
      const [flag] = await flagsOf(org);
      if (edited) await editedByPerson(db(), org, o.id);
      await resolveFlag(
        org,
        flag.id,
        "same_document",
        fillOf("90.00", "30.00"),
      );
      return billOf(org, o.id);
    };

    it("SG-20 an untouched older bill gets the record's VAT", async () => {
      expect(await run(false)).toMatchObject({
        total: "90.00",
        taxAmount: "30.00",
      });
    });

    it("SG-20 an edited older bill keeps its own", async () => {
      expect((await run(true)).taxAmount).toBe("0.00");
    });
  });

  it("SG-21 an older bill with no number is named by its supplier, never by a number of ours", async () => {
    const org = await newOrg();
    await seedBill(db(), org, {
      supplierInvoiceNumber: "",
      expenseDate: "2026-03-07",
      total: "90.00",
      taxAmount: "0.00",
    });
    const row = await arriving(org);
    await settle(org, row);
    const view = (
      await describeExceptions(org, await listExceptions(org))
    ).find((v) => v.flagKind === "suggested_match");
    expect(view?.related).toMatchObject({
      number: null,
      counterparty: "Typed supplier",
    });
  });

  it("SG-18 cards about the draft, open or handled, move to the older bill instead of vanishing", async () => {
    const org = await newOrg();
    const { older: o, draft, row, flag } = await seedSuggestion(org);
    const other = await arriving(org);
    const third = await seedBill(db(), org, {
      supplierInvoiceNumber: "C-3",
      expenseDate: "2026-01-05",
    });
    await db()
      .insert(documentFlags)
      .values([
        {
          orgId: org,
          kind: DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE,
          status: DOCUMENT_FLAG_STATUS.DISMISSED,
          documentId: draft.id,
          inboxItemId: row.id,
        },
        {
          orgId: org,
          kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
          documentId: third.id,
          relatedDocumentId: draft.id,
          inboxItemId: other.id,
        },
      ]);
    expect((await resolveFlag(org, flag.id, "same_document")).kind).toBe(
      "resolved",
    );
    const left = (await flagsOf(org)).filter((f) => f.id !== flag.id);
    expect(left).toHaveLength(2);
    expect(left.find((f) => f.kind === "cancelled_in_source")?.status).toBe(
      DOCUMENT_FLAG_STATUS.DISMISSED,
    );
    expect(left.find((f) => f.kind === "cancelled_in_source")?.documentId).toBe(
      o.id,
    );
    expect(left.find((f) => f.kind === "suggested_match")).toMatchObject({
      relatedDocumentId: o.id,
    });
  });

  it("SG-10 an edited new bill is not voided; Different still works", async () => {
    const org = await newOrg();
    const { draft, flag } = await seedSuggestion(org);
    await editedByPerson(db(), org, draft.id);

    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "unsupported",
      reason: "draft_edited",
    });
    expect(await liveOf(org)).toHaveLength(2);
    expect((await flagsOf(org))[0].status).toBe(DOCUMENT_FLAG_STATUS.OPEN);

    expect(await resolveFlag(org, flag.id, "different")).toEqual({
      kind: "dismissed",
    });
  });

  it("SG-10 a user's own file on the new bill moves to the older one", async () => {
    const org = await newOrg();
    const { older: o, draft, flag } = await seedSuggestion(org);
    const [own] = await db()
      .insert(files)
      .values({
        storedAt: new Date(),
        orgId: org,
        storageKey: `${org}/own.pdf`,
        originalName: "own.pdf",
        mimeType: "application/pdf",
        size: 1,
        sha256: "b".repeat(64),
      })
      .returning();
    await attachFile(db(), {
      orgId: org,
      documentId: draft.id,
      fileId: own.id,
      provenance: "manual",
    });
    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "resolved",
    });
    expect(await filesOf(o.id)).toHaveLength(2);
  });

  it("SC-5 copies the newer number into an older bill that has none", async () => {
    const org = await newOrg();
    const o = await seedBill(db(), org, {
      supplierInvoiceNumber: "",
      expenseDate: "2026-03-07",
      total: "90.00",
      taxAmount: "0.00",
    });
    const row = await arriving(org, {
      documentNumber: "TPY12",
      documentNumberNormalized: "TPY12",
    });
    const newer = await seedBill(db(), org, {
      total: "90.00",
      taxAmount: "0.00",
    });
    const flag = await seedFlag(db(), org, {
      kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
      documentId: newer.id,
      relatedDocumentId: o.id,
      inboxItemId: row.id,
    });
    const before = await billOf(org, o.id);

    await resolveFlag(org, flag.id, "same_document");

    const after = await billOf(org, o.id);
    expect(after.number).toBe("TPY12");
    // A stale edit form of the older bill is refused.
    expect(after.updatedAt.getTime()).toBeGreaterThan(
      before.updatedAt.getTime(),
    );
  });

  it("SC-5 keeps the older number, and one copy of a file both bills hold", async () => {
    const org = await newOrg();
    const { older: o, draft, flag } = await seedSuggestion(org);
    const file = async (hash: string) => {
      const [row] = await db()
        .insert(files)
        .values({
          storedAt: new Date(),
          orgId: org,
          storageKey: `${org}/${hash}.pdf`,
          originalName: `${hash}.pdf`,
          mimeType: "application/pdf",
          size: 1,
          sha256: hash.repeat(64),
        })
        .returning();
      return row.id;
    };
    const shared = await file("c");
    for (const documentId of [o.id, draft.id]) {
      await attachFile(db(), {
        orgId: org,
        documentId,
        fileId: shared,
        provenance: "manual",
      });
    }

    expect((await resolveFlag(org, flag.id, "same_document")).kind).toBe(
      "resolved",
    );

    expect((await billOf(org, o.id)).number).toBe("A-77");
    // The record's file and the shared one.
    expect(await filesOf(o.id)).toHaveLength(2);
  });

  it("Same document moves every file of the newer bill, however many", async () => {
    const org = await newOrg();
    const { older: o, draft, flag } = await seedSuggestion(org);
    const added = await db()
      .insert(files)
      .values(
        Array.from({ length: 12 }, (_, i) => ({
          orgId: org,
          storedAt: new Date(),
          storageKey: `${org}/${i}.pdf`,
          originalName: `${i}.pdf`,
          mimeType: "application/pdf",
          size: 1,
          sha256: String(i).padStart(64, "0"),
        })),
      )
      .returning();
    for (const file of added) {
      await attachFile(db(), {
        orgId: org,
        documentId: draft.id,
        fileId: file.id,
        provenance: "manual",
      });
    }
    const before = (await filesOf(o.id)).length;
    const moving = (await filesOf(draft.id)).length;
    expect(moving).toBeGreaterThanOrEqual(12);

    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "resolved",
    });
    expect(await filesOf(o.id)).toHaveLength(before + moving);
    expect(await filesOf(draft.id)).toHaveLength(0);
  });

  it("SG-10 notes and a category filled by the engine do not count as an edit", async () => {
    const org = await newOrg();
    const { draft, flag } = await seedSuggestion(org);
    await db()
      .update(documents)
      .set({ notes: "Filled", internalNotes: "Withholding 10%" })
      .where(eq(documents.id, draft.id));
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
    expect(await billsOf(org)).toHaveLength(2);
    expect((await reread(row.id)).documentId).toBe(draft.id);
    expect((await settle(org, row)).kind).toBe("duplicate");
    expect(await flagsOf(org)).toHaveLength(1);
  });

  it("SG-12 pressing Same document twice: the second says it was settled", async () => {
    const org = await newOrg();
    const { flag } = await seedSuggestion(org);
    expect((await resolveFlag(org, flag.id, "same_document")).kind).toBe(
      "resolved",
    );
    const settled = { kind: "unsupported", reason: "already_settled" };
    expect(await resolveFlag(org, flag.id, "same_document")).toEqual(settled);
    expect(await resolveFlag(org, flag.id, "different")).toEqual(settled);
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
    expect(await liveOf(org)).toHaveLength(2);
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
    expect(await billsOf(org)).toHaveLength(2);
  });

  it("OF-1 a second open card of a kind on one record cannot be inserted; a handled one does not block", async () => {
    const org = await newOrg();
    const row = await arriving(org);
    const values = {
      orgId: org,
      kind: DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
      inboxItemId: row.id,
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
