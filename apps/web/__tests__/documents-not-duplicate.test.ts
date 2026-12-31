import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  users,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
// Before anything that reaches lib/inbox: the lock mock below needs it.
import { serialReentrantLock } from "./helpers/org-lock-stub";
import {
  planFor,
  seedOrg,
  storedRow,
  seedFile,
} from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";
import { invoice } from "./helpers/mydata-sync-fixtures";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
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
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { draftKeyFor, type FlagAction } from "@/lib/inbox";
import { createFlag } from "@/lib/inbox/create-flag";
import { settlePurchase } from "@/lib/inbox/settle-purchase";
import { resolveInboxFlag } from "@/app/(app)/documents/actions";
import {
  createExpenseFromSourceRecord,
  resolveFlag,
} from "./helpers/inbox-writers";

/**
 * Covers "not a duplicate" and "Create expense" on stored rows via resolveFlag
 * and createExpenseFromSourceRecord. Rows carry no booked VAT, so the default
 * draft links without a VAT check.
 */
describe("not a duplicate, create expense (engine)", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    await ctx.db
      .insert(users)
      .values({ id: "u1", email: "u@example.test", name: "U" });
  });
  afterAll(async () => teardown());

  const newOrg = () => seedOrg(db(), `nd-${(n += 1)}-${randomUUID()}`);
  const row = (
    org: string,
    over: Partial<typeof inboxItems.$inferInsert> = {},
  ) => storedRow(db(), org, { bookedVat: null, ...over });

  const reread = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];
  const expensesOf = (org: string) => purchasesOf(db(), org);
  const flagsOf = (org: string) =>
    db().select().from(documentFlags).where(eq(documentFlags.orgId, org));
  const expense = async (org: string, id: string) =>
    (await expensesOf(org)).find((b) => b.id === id)!;

  /** Books a stored row as an expense, as a sync does. */
  async function book(org: string, r: InboxItem, total = "124.00") {
    const out = await settlePurchase(org, r, {
      prepare: async () =>
        planFor(
          dbHolder.current,
          org,
          total,
          total === "124.00" ? "24.00" : "0.00",
          {
            trusted: true,
          },
        ),
    });
    if (out.kind !== "created") throw new Error(`not booked: ${out.kind}`);
    return out.expenseId;
  }

  /** An open possible_duplicate card of `r` against `expenseId`. */
  async function flagged(org: string, r: InboxItem, expenseId: string) {
    return createFlag(
      dbHolder.current,
      org,
      DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      { type: "expense", id: expenseId },
      { id: r.id, amount: r.amount ?? "0", reason: "number_missing" },
    );
  }

  const notDup = (
    org: string,
    flagId: string,
    action: FlagAction = "not_duplicate",
  ) => resolveFlag(org, flagId, action);

  /** A row of the UID, linked to an expense seeded by hand (a NULL key unless given). */
  async function bookedSibling(
    org: string,
    uidValue: string,
    total: string,
    key?: string,
  ) {
    const made = await seedBill(db(), org, {
      total,
      taxAmount: "0.00",
      importKey: key,
    });
    const e = await expense(org, made.id);
    const r = await row(org, {
      sourceUid: uidValue,
      amount: total,
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: e.id,
    });
    return { e, r };
  }

  it("D-1 no UID, number missing: books its own expense under the own key", async () => {
    const org = await newOrg();
    const e1 = await book(org, await row(org, { sourceUid: "D1" }));
    const before = await expense(org, e1);
    const r2 = await row(org, {
      documentNumber: null,
      documentNumberNormalized: null,
    });
    const flag = await flagged(org, r2, e1);

    const result = await notDup(org, flag);

    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    expect((await expense(org, result.expenseId)).importIdempotencyKey).toBe(
      draftKeyFor(r2, { own: true }),
    );
    expect((await flagsOf(org))[0].status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
    const after = await reread(r2.id);
    expect(after).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: result.expenseId,
      linkMethod: INBOX_ITEM_LINK_METHOD.NEW,
    });
    expect(await expense(org, e1)).toEqual(before);
    expect(await expensesOf(org)).toHaveLength(2);
  });

  it("D-2 the same UID and equal values: books its own expense, never links back to the rejected one", async () => {
    const org = await newOrg();
    const e1 = await book(org, await row(org, { sourceUid: "D2" }));
    const r2 = await row(org, { sourceUid: "D2" });
    const flag = await flagged(org, r2, e1);

    const result = await notDup(org, flag);

    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    expect(result.expenseId).not.toBe(e1);
    expect((await expense(org, result.expenseId)).importIdempotencyKey).toBe(
      draftKeyFor(r2, { own: true }),
    );
    expect(await expensesOf(org)).toHaveLength(2);
  });

  it("D-2 a UID sibling that holds these values is linked, no new expense", async () => {
    const org = await newOrg();
    const e1 = await book(org, await row(org, { sourceUid: "D2B" }));
    const { e: e3 } = await bookedSibling(org, "D2B", "150.00");
    const r2 = await row(org, { sourceUid: "D2B", amount: "150.00" });
    const flag = await flagged(org, r2, e1);

    const result = await notDup(org, flag);

    expect(result).toEqual({ kind: "linked", expenseId: e3.id });
    expect(await expensesOf(org)).toHaveLength(2);
    expect((await flagsOf(org))[0].status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
    expect(await reread(r2.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: e3.id,
      linkMethod: INBOX_ITEM_LINK_METHOD.UID,
    });
  });

  it("D-3 several equal siblings, or a number match: books under the own key", async () => {
    const org = await newOrg();
    const { e: a } = await bookedSibling(org, "D3", "124.00");
    await bookedSibling(org, "D3", "124.00");
    const r2 = await row(org, { sourceUid: "D3" });
    const several = await notDup(org, await flagged(org, r2, a.id));
    expect(several.kind).toBe("created");

    // A number match is not UID or MARK: it never links on "Not a duplicate".
    const org2 = await newOrg();
    const e1 = await book(org2, await row(org2, { sourceUid: "D3N" }));
    const r3 = await row(org2);
    const byNumber = await notDup(org2, await flagged(org2, r3, e1));
    expect(byNumber.kind).toBe("created");
    expect(await expensesOf(org2)).toHaveLength(2);
    expect((await reread(r3.id)).linkMethod).toBe(INBOX_ITEM_LINK_METHOD.NEW);
  });

  it("D-4 own-key gaps", async () => {
    // (a) "Create expense" without a flag links the UID sibling; no NULL-key expense.
    const org = await newOrg();
    const e1 = await book(org, await row(org, { sourceUid: "D4A" }));
    const r2 = await row(org, { sourceUid: "D4A" });
    expect(await createExpenseFromSourceRecord(org, r2.id)).toEqual({
      kind: "exists",
      expenseId: e1,
    });
    expect(await expensesOf(org)).toHaveLength(1);

    // (b) the sibling's expense has a NULL key: "Not a duplicate" does not adopt it.
    const org2 = await newOrg();
    const { e } = await bookedSibling(org2, "D4B", "100.00");
    const r3 = await row(org2, { sourceUid: "D4B", amount: "124.00" });
    const flag = await flagged(org2, r3, e.id);
    const result = await notDup(org2, flag);
    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    expect(result.expenseId).not.toBe(e.id);
    expect((await expense(org2, result.expenseId)).importIdempotencyKey).toBe(
      draftKeyFor(r3, { own: true }),
    );
    expect(await expense(org2, e.id)).toEqual(e);

    // (c) every expense made here has a src: key.
    for (const x of [...(await expensesOf(org)), ...(await expensesOf(org2))]) {
      if (x.id === e.id) continue;
      expect(x.importIdempotencyKey).toMatch(
        /^src:mydata_received:[0-9a-f]{32}$/,
      );
    }
  });

  it("D-5 linked: the second record of the own expense links, the action says existing", async () => {
    const org = await newOrg();
    getSessionMock.mockResolvedValue({
      user: { id: "u1", name: "U", email: "u@example.test" },
      org: { id: org },
      role: "owner",
    });
    const e1 = await book(org, await row(org, { sourceUid: "D5" }));
    // The action books from the record's own payload, as a sync does.
    const again = () =>
      row(org, {
        sourceUid: "D5",
        amount: "150.00",
        rawPayloadJson: invoice("D5", {
          lines: [{ net: "150.00", vat: "0.00", cat: "7" }],
        }),
      });
    const r2 = await again();
    const r3 = await again();
    const f2 = await flagged(org, r2, e1);
    const f3 = await flagged(org, r3, e1);

    const first = await resolveInboxFlag({
      flagId: f2,
      action: "not_duplicate",
    });
    const e2 = (await reread(r2.id)).documentId!;
    expect(first).toMatchObject({
      ok: true,
      data: { kind: "created", expenseId: e2 },
    });
    expect((await expense(org, e2)).importIdempotencyKey).toBe(
      draftKeyFor(r2, { own: true }),
    );

    const second = await resolveInboxFlag({
      flagId: f3,
      action: "not_duplicate",
    });
    expect(second).toMatchObject({
      ok: true,
      data: { kind: "linked", expenseId: e2 },
    });
    expect(await expensesOf(org)).toHaveLength(2);
    expect(await reread(r3.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: e2,
      linkMethod: INBOX_ITEM_LINK_METHOD.UID,
    });
    expect(
      (await flagsOf(org)).every(
        (f) => f.status === DOCUMENT_FLAG_STATUS.RESOLVED,
      ),
    ).toBe(true);
  });

  it("D-7 refusals leave the flag open and book nothing", async () => {
    const org = await newOrg();
    const e1 = await book(org, await row(org, { sourceUid: "D7" }));
    const never = vi.fn();
    const check = async (
      r: InboxItem,
      reason: string | undefined,
      prepare: Parameters<typeof resolveFlag>[5] = never,
    ) => {
      const flag = await flagged(org, r, e1);
      const result = await resolveFlag(
        org,
        flag,
        "not_duplicate",
        undefined,
        undefined,
        prepare,
      );
      expect(result).toEqual(
        reason ? { kind: "unsupported", reason } : { kind: "unsupported" },
      );
      const [open] = await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.id, flag));
      expect(open.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
      expect((await reread(r.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    };

    await check(
      await row(org, {
        kind: "credit_note",
        source: "mydata_transmitted",
        direction: "sale",
        externalRef: "D7-SALE",
      }),
      // A sale card never becomes an expense: the button table refuses it.
      undefined,
    );
    await check(
      await row(org, {
        reviewReason: "supplier_vat_charged",
        externalRef: "D7-REV",
      }),
      "source_review",
    );
    await check(
      await row(org, {
        kind: "supplier_credit",
        source: "mailbox",
        externalRef: "D7-MAIL",
      }),
      "credit_note",
    );
    await check(
      await row(org, { currency: "XTS", externalRef: "D7-CUR" }),
      "currency",
    );
    await check(
      await row(org, { kind: "supplier_credit", externalRef: "D7-INC" }),
      "incomplete",
      async () => ({ refused: "incomplete" }),
    );
    await check(
      await row(org, { kind: "supplier_credit", externalRef: "D7-TOT" }),
      "credit_totals",
      async () => ({ refused: "credit_totals" }),
    );
    expect(never).not.toHaveBeenCalled();
    expect(await expensesOf(org)).toHaveLength(1);
  });

  it("D-8 a row linked or ignored meanwhile is not_found, and two clicks book one expense", async () => {
    const org = await newOrg();
    const e1 = await book(org, await row(org, { sourceUid: "D8" }));
    const r2 = await row(org, { sourceUid: "D8", amount: "150.00" });
    const flag = await flagged(org, r2, e1);
    // A sync linked the row meanwhile.
    await db()
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.MATCHED, documentId: e1 })
      .where(eq(inboxItems.id, r2.id));
    expect(await notDup(org, flag)).toEqual({ kind: "not_found" });

    const r3 = await row(org, { sourceUid: "D8", amount: "170.00" });
    const flag3 = await flagged(org, r3, e1);
    await db()
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.IGNORED })
      .where(eq(inboxItems.id, r3.id));
    expect(await notDup(org, flag3)).toEqual({ kind: "not_found" });

    const r4 = await row(org, { sourceUid: "D8", amount: "190.00" });
    const flag4 = await flagged(org, r4, e1);
    const before = (await expensesOf(org)).length;
    const results = await Promise.all([notDup(org, flag4), notDup(org, flag4)]);
    expect(results.map((r) => r.kind).sort()).toEqual([
      "created",
      "unsupported",
    ]);
    expect(results).toContainEqual({
      kind: "unsupported",
      reason: "already_settled",
    });
    expect(await expensesOf(org)).toHaveLength(before + 1);
  });

  it("D-10 an equal waiting twin: Create expense links both rows to one expense", async () => {
    const org = await newOrg();
    const waiting = await row(org, { sourceUid: "D10", externalRef: "D10-A" });
    const r2 = await row(org, { sourceUid: "D10", externalRef: "D10-B" });

    const result = await createExpenseFromSourceRecord(org, r2.id);

    expect(result.kind).toBe("created");
    const all = await expensesOf(org);
    expect(all).toHaveLength(1);
    for (const r of [waiting, r2]) {
      expect(await reread(r.id)).toMatchObject({
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: all[0].id,
      });
    }
  });

  it("D-10 an unread file books nothing and leaves a waiting record alone", async () => {
    const org = await newOrg();
    const waiting = await row(org, {
      sourceUid: null,
      externalRef: "D10B-A",
      amount: "100.00",
    });
    const unread = await row(org, {
      source: "mailbox",
      externalRef: "D10B-MAIL",
      amount: null,
      issueDate: "2026-03-12",
      fileId: (
        await seedFile(db(), org, {
          sha256: "d10b".padEnd(64, "0"),
          originalName: "scan.pdf",
          storageKey: `${org}/sources/d10b.pdf`,
        })
      ).id,
      fetchedAt: new Date(Date.now() - 2 * 3_600_000),
      rawPayloadJson: { read: { state: "incomplete" } },
    });

    const result = await createExpenseFromSourceRecord(org, unread.id);

    // An unread file is never booked from its record (D17).
    expect(result).toEqual({ kind: "unsupported", reason: "incomplete" });
    expect(await expensesOf(org)).toHaveLength(0);
    expect((await reread(unread.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect((await reread(waiting.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("D-7b a refused write on a credit note is a mismatch card, like an invoice", async () => {
    const org = await newOrg();
    const e1 = await seedBill(db(), org, {
      total: "-50.00",
      taxAmount: "0.00",
      supplierInvoiceNumber: "CN-1",
    });
    const r = await row(org, {
      kind: "supplier_credit",
      amount: "50.00",
      documentNumber: "CN-9",
      documentNumberNormalized: "CN9",
    });
    // An earlier try left an expense under the own key with another total.
    await seedBill(db(), org, {
      total: "-70.00",
      taxAmount: "0.00",
      supplierInvoiceNumber: "CN-9",
      importKey: draftKeyFor(r, { own: true }),
    });
    const flag = await flagged(org, r, e1.id);

    const result = await resolveFlag(
      org,
      flag,
      "not_duplicate",
      undefined,
      undefined,
      async () =>
        planFor(dbHolder.current, org, "-50.00", "0.00", { trusted: true }),
    );

    expect(result).toEqual({ kind: "unsupported", reason: "amount_mismatch" });
    const kinds = (await flagsOf(org)).map((f) => f.kind);
    expect(kinds).toContain(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect((await reread(r.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("D-11 a review naming only waiting records books; one naming an expense is flagged", async () => {
    const org = await newOrg();
    await row(org, { sourceUid: "D11", externalRef: "D11-A", amount: "99.00" });
    const r2 = await row(org, { sourceUid: "D11", externalRef: "D11-B" });
    expect((await createExpenseFromSourceRecord(org, r2.id)).kind).toBe(
      "created",
    );

    const org2 = await newOrg();
    const e1 = await book(org2, await row(org2, { sourceUid: "D11B" }));
    const dup = await row(org2, { counterpartyTaxId: null });
    expect(await createExpenseFromSourceRecord(org2, dup.id)).toEqual({
      kind: "unsupported",
      reason: "duplicate_found",
    });
    const differs = await row(org2, { amount: "130.00" });
    expect(await createExpenseFromSourceRecord(org2, differs.id)).toEqual({
      kind: "unsupported",
      reason: "amount_mismatch",
    });
    const kinds = (await flagsOf(org2)).map((f) => [f.kind, f.documentId]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        [DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE, e1],
        [DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH, e1],
      ]),
    );
  });

  it("D-12 another organisation's flag or row is not_found", async () => {
    const org = await newOrg();
    const other = await newOrg();
    const e1 = await book(org, await row(org, { sourceUid: "D12" }));
    const r2 = await row(org, { sourceUid: "D12", amount: "150.00" });
    const flag = await flagged(org, r2, e1);
    expect(await notDup(other, flag)).toEqual({ kind: "not_found" });
    expect(await createExpenseFromSourceRecord(other, r2.id)).toEqual({
      kind: "not_found",
    });
    expect(
      (
        await db()
          .select()
          .from(documentFlags)
          .where(
            and(
              eq(documentFlags.id, flag),
              eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
            ),
          )
      ).length,
    ).toBe(1);
  });
});
