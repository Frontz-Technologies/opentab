import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  activities,
  documentFlags,
  documents,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
  users,
  type DocumentFlagKind,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";
import { invoice } from "./helpers/mydata-sync-fixtures";
import { refreshStoredRow } from "@/lib/inbox";
import { normalizeDocumentNumber } from "@/lib/books";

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
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
// The records seeded here carry no payload, so the country has no lines to offer.
vi.mock("@/lib/country", async (importOriginal) => {
  const { fillOf } = await import("./helpers/documents-fixtures");
  return {
    ...(await importOriginal<typeof import("@/lib/country")>()),
    fillMissingVat: fillOf("130.00", "30.00"),
  };
});
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  confirmNoVat,
  createBillFromRecord,
  ignoreInboxItem,
  resolveInboxFlag,
} from "@/app/(app)/documents/actions";

/** One card button. */
const answer = (flagId: string, action: string, extra: object = {}) =>
  resolveInboxFlag({ flagId, action, ...extra });
const keepMine = (id: string) => answer(id, "keep");
const sourceValues = (id: string, amounts: unknown) =>
  answer(id, "use_source", { shown: amounts });
const noVat = (documentId: string) => confirmNoVat({ documentId });
const create = (inboxItemId: string) => createBillFromRecord({ inboxItemId });
const ignore = (inboxItemId: string) => ignoreInboxItem({ inboxItemId });

const done = (kind: string) => ({ ok: true, data: { kind } });
const failed = (code: string, reason?: string) => ({
  ok: false,
  error: {
    code,
    ...(reason && { issues: [{ path: "reason", message: reason }] }),
  },
});

/** What the dialog shows for seedMismatch: expense 124 / VAT 24, record 130 / VAT 30. */
const shown = {
  expenseTotal: "124.00",
  expenseVat: "24.00",
  recordTotal: "130.00",
  recordVat: "30.00",
};

const NIL_UUID = "00000000-0000-4000-8000-000000000000";

describe("documents page actions", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  const asRole = (role: string, org = orgId) =>
    getSessionMock.mockResolvedValue({
      user: { id: "u1", name: "U", email: "u@example.test" },
      org: { id: org },
      role,
    });

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "pg-act-a");
    otherOrgId = await seedOrg(ctx.db, "pg-act-b");
    await ctx.db
      .insert(users)
      .values({ id: "u1", email: "u@example.test", name: "U" });
  });
  afterAll(async () => teardown());
  beforeEach(() => asRole("owner"));

  async function seedMismatch(forOrg = orgId) {
    const expense = await seedBill(dbHolder.current, forOrg);
    const [doc] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId: forOrg,
        kind: "bill",
        source: "mydata_received",
        externalRef: `PG-${Math.random()}`,
        amount: "130.00",
        currency: "EUR",
        issueDate: "2026-03-10",
      })
      .returning();
    const [flag] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: forOrg,
        kind: "amount_mismatch",
        documentId: expense.id,
        inboxItemId: doc.id,
        detailJson: { reason: "values_differ" },
      })
      .returning();
    return { expense, doc, flag };
  }

  it("B44: the button books 124.00 of a record whose deductions make it 119.00", async () => {
    const org = await seedOrg(dbHolder.current, "pg-act-b44");
    asRole("owner", org);
    const [doc] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId: org,
        kind: "bill",
        source: "mydata_received",
        externalRef: "400000000000044",
        amount: "119.00",
        bookedVat: "24.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        counterpartyName: "Supplier SA",
        rawPayloadJson: invoice("400000000000044", {
          date: "2026-03-10",
          gross: "119.00",
          summary: { totalDeductionsAmount: "5.00" },
        }),
      })
      .returning();
    const result = await create(doc.id);
    expect(result).toMatchObject(done("created"));
    const [bill] = await dbHolder.current
      .select()
      .from(documents)
      .where(
        eq(
          documents.id,
          (result as { data: { expenseId: string } }).data.expenseId,
        ),
      );
    expect(bill.payableTotal).toBe("124.00");
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.documentId, bill.id));
    expect(flags.map((f) => f.kind)).toEqual(["amount_mismatch"]);
  });

  it("says why when more is withheld than the record is worth", async () => {
    const org = await seedOrg(dbHolder.current, "pg-act-kept");
    asRole("owner", org);
    const [doc] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId: org,
        kind: "bill",
        source: "mydata_received",
        externalRef: "400000000000045",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        counterpartyName: "Supplier SA",
        rawPayloadJson: invoice("400000000000045", {
          date: "2026-03-10",
          summary: { totalWithheldAmount: "124.01" },
        }),
      })
      .returning();
    expect(await create(doc.id)).toMatchObject(
      failed("invalid_state", "build_kept_back"),
    );
  });

  it("throws without a session", async () => {
    getSessionMock.mockResolvedValue(null);
    await expect(keepMine(NIL_UUID)).rejects.toThrow("Unauthorized");
    await expect(ignore(NIL_UUID)).rejects.toThrow("Unauthorized");
    await expect(sourceValues("not-a-uuid", {} as never)).rejects.toThrow(
      "Unauthorized",
    );
  });

  it("SG-15 an accountant cannot settle a suggestion card, and a bad id is invalid", async () => {
    const { flag } = await seedMismatch();
    asRole("accountant");
    expect(await answer(flag.id, "same_document")).toMatchObject(
      failed("forbidden"),
    );
    expect(await answer(flag.id, "different")).toMatchObject(
      failed("forbidden"),
    );
    asRole("owner");
    expect(await answer("not-a-uuid", "same_document")).toMatchObject(
      failed("invalid_input"),
    );
    expect(await answer(NIL_UUID, "different")).toMatchObject(
      failed("not_found"),
    );
  });

  it("rejects the accountant role without changing anything", async () => {
    const { flag, doc, expense } = await seedMismatch();
    asRole("accountant");
    expect(await keepMine(flag.id)).toMatchObject(failed("forbidden"));
    expect(await sourceValues(flag.id, shown)).toMatchObject(
      failed("forbidden"),
    );
    expect(await noVat(expense.id)).toMatchObject(failed("forbidden"));
    expect(await create(doc.id)).toMatchObject(failed("forbidden"));
    expect(await ignore(doc.id)).toMatchObject(failed("forbidden"));
    const [still] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(still.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("keepMine refuses a source_review card and leaves it open", async () => {
    const { flag, doc } = await seedMismatch();
    await dbHolder.current
      .update(documentFlags)
      .set({ kind: "source_review", documentId: null })
      .where(eq(documentFlags.id, flag.id));
    expect(await keepMine(flag.id)).toMatchObject(
      failed("invalid_state", "unsupported"),
    );
    const [still] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(still.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, doc.id));
    expect(row.status).not.toBe(3);
  });

  it("an accountant sending a malformed token gets forbidden, not invalid", async () => {
    const { flag } = await seedMismatch();
    asRole("accountant");
    for (const token of [undefined, {}, { ...shown, recordVat: "30,00" }]) {
      expect(await sourceValues(flag.id, token as never)).toMatchObject(
        failed("forbidden"),
      );
    }
  });

  it("rejects ids that are not UUIDs", async () => {
    for (const call of [
      () => keepMine("nope"),
      () => sourceValues("nope", shown),
      () => answer("nope", "duplicate"),
      () => answer("nope", "not_duplicate"),
      () => noVat("nope"),
      () => create("nope"),
      () => ignore("nope"),
    ]) {
      expect(await call()).toMatchObject(failed("invalid_input"));
    }
  });

  it("refuses to use the source values of a linked row whose record needs a person", async () => {
    const { flag, doc, expense } = await seedMismatch();
    await dbHolder.current
      .update(inboxItems)
      .set({
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: expense.id,
      })
      .where(eq(inboxItems.id, doc.id));
    await refreshStoredRow(orgId, doc.id, {
      direction: doc.direction,
      sourceUid: doc.sourceUid,
      bareNumber: doc.bareNumber,
      withheldAmount: doc.withheldAmount,
      counterpartyName: doc.counterpartyName,
      counterpartyTaxId: doc.counterpartyTaxId,
      source: "mydata_received",
      amount: "130.00",
      reviewReason: "supplier_vat_charged",
    });

    expect(await sourceValues(flag.id, shown)).toMatchObject({
      ok: false,
    });
    const [still] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(still.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("settles a flag once; the second click says already settled", async () => {
    const { flag, expense } = await seedMismatch();
    expect(await sourceValues(flag.id, shown)).toMatchObject(done("resolved"));
    expect(await sourceValues(flag.id, shown)).toMatchObject(
      failed("invalid_state", "already_settled"),
    );
    // One audit row, by the person who clicked.
    const trace = await dbHolder.current
      .select()
      .from(activities)
      .where(eq(activities.entityId, expense.id));
    expect(trace.map((a) => [a.type, a.userId])).toEqual([
      ["document.updated", "u1"],
    ]);
  });

  it("needs the amounts the dialog showed, well formed, and changes nothing without them", async () => {
    const { flag } = await seedMismatch();
    for (const token of [
      undefined,
      {},
      { ...shown, recordVat: "30,00" },
      { ...shown, expenseTotal: "abc" },
    ]) {
      expect(await sourceValues(flag.id, token as never)).toMatchObject(
        failed("invalid_input"),
      );
    }
    const [open] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(open.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("returns changed when the amounts are not the ones shown", async () => {
    const { flag, expense } = await seedMismatch();
    expect(
      await sourceValues(flag.id, { ...shown, expenseTotal: "125.00" }),
    ).toMatchObject(done("changed"));
    const trace = await dbHolder.current
      .select()
      .from(activities)
      .where(eq(activities.entityId, expense.id));
    expect(trace).toHaveLength(0);
  });

  it("cannot touch another org's flag, expense or record", async () => {
    const theirs = await seedMismatch(otherOrgId);
    expect(await keepMine(theirs.flag.id)).toMatchObject(failed("not_found"));
    expect(await noVat(theirs.expense.id)).toMatchObject(failed("not_found"));
    expect(await ignore(theirs.doc.id)).toMatchObject(failed("not_found"));
    expect(await create(theirs.doc.id)).toMatchObject(failed("not_found"));
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, theirs.flag.id));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  describe("mark as done", () => {
    async function seedFlag(kind: DocumentFlagKind, forOrg = orgId) {
      const seeded = await seedMismatch(forOrg);
      await dbHolder.current
        .update(documentFlags)
        .set({ kind })
        .where(eq(documentFlags.id, seeded.flag.id));
      return seeded;
    }

    it("dismisses any open flag and ignores its unlinked record", async () => {
      for (const kind of ["number_conflict", "cancelled_in_source"] as const) {
        const { flag, doc } = await seedFlag(kind);
        expect(await answer(flag.id, "dismiss")).toMatchObject(
          done("dismissed"),
        );
        const [closed] = await dbHolder.current
          .select()
          .from(documentFlags)
          .where(eq(documentFlags.id, flag.id));
        expect(closed.status).toBe(DOCUMENT_FLAG_STATUS.DISMISSED);
        const [row] = await dbHolder.current
          .select()
          .from(inboxItems)
          .where(eq(inboxItems.id, doc.id));
        expect(row.status).toBe(INBOX_ITEM_STATUS.IGNORED);
        expect(await answer(flag.id, "dismiss")).toMatchObject(
          failed("invalid_state", "already_settled"),
        );
      }
    });

    it("is refused for an accountant, a bad id and another org", async () => {
      const { flag } = await seedFlag("number_conflict");
      const theirs = await seedFlag("number_conflict", otherOrgId);
      expect(await answer("nope", "dismiss")).toMatchObject(
        failed("invalid_input"),
      );
      expect(await answer(theirs.flag.id, "dismiss")).toMatchObject(
        failed("not_found"),
      );
      asRole("accountant");
      expect(await answer(flag.id, "dismiss")).toMatchObject(
        failed("forbidden"),
      );
      const [still] = await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.id, flag.id));
      expect(still.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    });
  });

  it("uses the org of the session, not one from the client", async () => {
    const mine = await seedMismatch(orgId);
    asRole("owner", otherOrgId);
    expect(await keepMine(mine.flag.id)).toMatchObject(failed("not_found"));
  });

  it("creates an expense from a record and ignores another", async () => {
    const a = await seedMismatch();
    await dbHolder.current
      .delete(documentFlags)
      .where(eq(documentFlags.id, a.flag.id));
    // An unpaid bill has to name who is owed.
    await dbHolder.current
      .update(inboxItems)
      .set({
        counterpartyName: "Supplier SA",
        rawPayloadJson: invoice("400000000000130", {
          date: "2026-03-10",
          lines: [{ net: "100.00", vat: "30.00", cat: "1" }],
        }),
      })
      .where(eq(inboxItems.id, a.doc.id));
    const result = await create(a.doc.id);
    expect(result).toMatchObject(done("created"));
    const synced = (await purchasesOf(dbHolder.current, orgId)).filter(
      (b) => b.origin === "integration",
    );
    expect(synced).toMatchObject([
      { kind: "bill", origin: "integration", total: "130.00" },
    ]);

    const b = await seedMismatch();
    await dbHolder.current
      .delete(documentFlags)
      .where(eq(documentFlags.id, b.flag.id));
    expect(await ignore(b.doc.id)).toMatchObject(done("ignored"));
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, b.doc.id));
    expect(row.status).toBe(INBOX_ITEM_STATUS.IGNORED);
  });

  it("says the expense already exists when the invoice is one the user typed in", async () => {
    const org = await seedOrg(dbHolder.current, "pg-act-exists");
    asRole("owner", org);
    const typed = await seedBill(dbHolder.current, org);
    const [doc] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId: org,
        kind: "bill",
        source: "mydata_received",
        externalRef: "PG-EXISTS",
        counterpartyTaxId: "EL123456789",
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 0012",
        documentNumberNormalized: normalizeDocumentNumber("TPY 0012"),
      })
      .returning();
    expect(await create(doc.id)).toMatchObject({
      ok: true,
      data: { kind: "linked", expenseId: typed.id },
    });
  });

  it("reports why a record cannot become an expense", async () => {
    const { doc, flag } = await seedMismatch();
    await dbHolder.current
      .delete(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    await dbHolder.current
      .update(inboxItems)
      // A mailed credit note: nothing states its lines.
      .set({ kind: "supplier_credit", source: "mailbox" })
      .where(eq(inboxItems.id, doc.id));
    expect(await create(doc.id)).toMatchObject(
      failed("invalid_state", "credit_note"),
    );
  });
});
