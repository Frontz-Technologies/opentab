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
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
  users,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";
import { invoice } from "./helpers/mydata-sync-fixtures";
import { refreshStoredRow } from "@/lib/documents";
import { normalizeDocumentNumber } from "@/lib/books";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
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
  applySourceValues,
  confirmDuplicate,
  createExpenseFromRecord,
  ignoreRecord,
  keepMine,
  markDifferent,
  markFlagDone,
  markNoVat,
  notDuplicate,
  sameDocument,
} from "@/app/(app)/documents/actions";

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
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: forOrg,
        countryCode: "GR",
        kind: "invoice",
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
        inboundDocumentId: doc.id,
        detailJson: { reason: "values_differ" },
      })
      .returning();
    return { expense, doc, flag };
  }

  it("B44: the button books 124.00 of a record whose deductions make it 119.00", async () => {
    const org = await seedOrg(dbHolder.current, "pg-act-b44");
    asRole("owner", org);
    const [doc] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: org,
        countryCode: "GR",
        kind: "invoice",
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
    const result = await createExpenseFromRecord(doc.id);
    expect(result).toMatchObject({ success: true });
    const [bill] = await dbHolder.current
      .select()
      .from(documents)
      .where(eq(documents.id, (result as { expenseId: string }).expenseId));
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
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: org,
        countryCode: "GR",
        kind: "invoice",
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
    expect(await createExpenseFromRecord(doc.id)).toEqual({
      success: false,
      error: "unsupported",
      reason: "build_kept_back",
    });
  });

  it("throws without a session", async () => {
    getSessionMock.mockResolvedValue(null);
    await expect(keepMine(NIL_UUID)).rejects.toThrow("Unauthorized");
    await expect(ignoreRecord(NIL_UUID)).rejects.toThrow("Unauthorized");
    await expect(applySourceValues("not-a-uuid", {} as never)).rejects.toThrow(
      "Unauthorized",
    );
  });

  it("SG-15 an accountant cannot settle a suggestion card, and a bad id is invalid", async () => {
    const { flag } = await seedMismatch();
    asRole("accountant");
    expect(await sameDocument(flag.id)).toEqual({
      success: false,
      error: "forbidden",
    });
    expect(await markDifferent(flag.id)).toEqual({
      success: false,
      error: "forbidden",
    });
    asRole("owner");
    expect(await sameDocument("not-a-uuid")).toMatchObject({
      error: "invalid",
    });
    expect(await markDifferent(NIL_UUID)).toMatchObject({
      error: "not_found",
    });
  });

  it("rejects the accountant role without changing anything", async () => {
    const { flag, doc, expense } = await seedMismatch();
    asRole("accountant");
    expect(await keepMine(flag.id)).toEqual({
      success: false,
      error: "forbidden",
    });
    expect(await applySourceValues(flag.id, shown)).toMatchObject({
      error: "forbidden",
    });
    expect(await markNoVat(expense.id)).toMatchObject({ error: "forbidden" });
    expect(await createExpenseFromRecord(doc.id)).toMatchObject({
      error: "forbidden",
    });
    expect(await ignoreRecord(doc.id)).toMatchObject({ error: "forbidden" });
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
    expect(await keepMine(flag.id)).toMatchObject({
      success: false,
      error: "unsupported",
    });
    const [still] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(still.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, doc.id));
    expect(row.status).not.toBe(3);
  });

  it("an accountant sending a malformed token gets forbidden, not invalid", async () => {
    const { flag } = await seedMismatch();
    asRole("accountant");
    for (const token of [undefined, {}, { ...shown, recordVat: "30,00" }]) {
      expect(await applySourceValues(flag.id, token as never)).toEqual({
        success: false,
        error: "forbidden",
      });
    }
  });

  it("rejects ids that are not UUIDs", async () => {
    for (const call of [
      () => keepMine("nope"),
      () => applySourceValues("nope", shown),
      () => confirmDuplicate("nope"),
      () => notDuplicate("nope"),
      () => markNoVat("nope"),
      () => createExpenseFromRecord("nope"),
      () => ignoreRecord("nope"),
    ]) {
      expect(await call()).toEqual({ success: false, error: "invalid" });
    }
  });

  it("refuses to use the source values of a linked row whose record needs a person", async () => {
    const { flag, doc, expense } = await seedMismatch();
    await dbHolder.current
      .update(inboundDocuments)
      .set({
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        documentId: expense.id,
      })
      .where(eq(inboundDocuments.id, doc.id));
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

    expect(await applySourceValues(flag.id, shown)).toMatchObject({
      success: false,
    });
    const [still] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(still.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("settles a flag once; the second click says already settled", async () => {
    const { flag, expense } = await seedMismatch();
    expect(await applySourceValues(flag.id, shown)).toEqual({ success: true });
    expect(await applySourceValues(flag.id, shown)).toEqual({
      success: false,
      error: "unsupported",
      reason: "already_settled",
    });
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
      expect(await applySourceValues(flag.id, token as never)).toEqual({
        success: false,
        error: "invalid",
      });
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
      await applySourceValues(flag.id, { ...shown, expenseTotal: "125.00" }),
    ).toEqual({ success: false, error: "changed" });
    const trace = await dbHolder.current
      .select()
      .from(activities)
      .where(eq(activities.entityId, expense.id));
    expect(trace).toHaveLength(0);
  });

  it("cannot touch another org's flag, expense or record", async () => {
    const theirs = await seedMismatch(otherOrgId);
    expect(await keepMine(theirs.flag.id)).toMatchObject({
      error: "not_found",
    });
    expect(await markNoVat(theirs.expense.id)).toMatchObject({
      error: "not_found",
    });
    expect(await ignoreRecord(theirs.doc.id)).toMatchObject({
      error: "not_found",
    });
    expect(await createExpenseFromRecord(theirs.doc.id)).toMatchObject({
      error: "not_found",
    });
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, theirs.flag.id));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  describe("mark as done", () => {
    async function seedFlag(kind: string, forOrg = orgId) {
      const seeded = await seedMismatch(forOrg);
      await dbHolder.current
        .update(documentFlags)
        .set({ kind })
        .where(eq(documentFlags.id, seeded.flag.id));
      return seeded;
    }

    it("dismisses any open flag and ignores its unlinked record", async () => {
      for (const kind of ["number_conflict", "cancelled_in_source", "x_new"]) {
        const { flag, doc } = await seedFlag(kind);
        expect(await markFlagDone(flag.id)).toEqual({ success: true });
        const [closed] = await dbHolder.current
          .select()
          .from(documentFlags)
          .where(eq(documentFlags.id, flag.id));
        expect(closed.status).toBe(DOCUMENT_FLAG_STATUS.DISMISSED);
        const [row] = await dbHolder.current
          .select()
          .from(inboundDocuments)
          .where(eq(inboundDocuments.id, doc.id));
        expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
        expect(await markFlagDone(flag.id)).toMatchObject({
          reason: "already_settled",
        });
      }
    });

    it("is refused for an accountant, a bad id and another org", async () => {
      const { flag } = await seedFlag("number_conflict");
      const theirs = await seedFlag("number_conflict", otherOrgId);
      expect(await markFlagDone("nope")).toEqual({
        success: false,
        error: "invalid",
      });
      expect(await markFlagDone(theirs.flag.id)).toMatchObject({
        error: "not_found",
      });
      asRole("accountant");
      expect(await markFlagDone(flag.id)).toMatchObject({
        error: "forbidden",
      });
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
    expect(await keepMine(mine.flag.id)).toMatchObject({ error: "not_found" });
  });

  it("creates an expense from a record and ignores another", async () => {
    const a = await seedMismatch();
    await dbHolder.current
      .delete(documentFlags)
      .where(eq(documentFlags.id, a.flag.id));
    // An unpaid bill has to name who is owed.
    await dbHolder.current
      .update(inboundDocuments)
      .set({
        counterpartyName: "Supplier SA",
        rawPayloadJson: invoice("400000000000130", {
          date: "2026-03-10",
          lines: [{ net: "100.00", vat: "30.00", cat: "1" }],
        }),
      })
      .where(eq(inboundDocuments.id, a.doc.id));
    const result = await createExpenseFromRecord(a.doc.id);
    expect(result.success).toBe(true);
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
    expect(await ignoreRecord(b.doc.id)).toEqual({ success: true });
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, b.doc.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
  });

  it("says the expense already exists when the invoice is one the user typed in", async () => {
    const org = await seedOrg(dbHolder.current, "pg-act-exists");
    asRole("owner", org);
    const typed = await seedBill(dbHolder.current, org);
    const [doc] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: org,
        countryCode: "GR",
        kind: "invoice",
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
    expect(await createExpenseFromRecord(doc.id)).toEqual({
      success: true,
      expenseId: typed.id,
      existing: true,
    });
  });

  it("reports why a record cannot become an expense", async () => {
    const { doc, flag } = await seedMismatch();
    await dbHolder.current
      .delete(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    await dbHolder.current
      .update(inboundDocuments)
      // A mailed credit note: nothing states its lines.
      .set({ kind: "credit_note", source: "mailbox" })
      .where(eq(inboundDocuments.id, doc.id));
    expect(await createExpenseFromRecord(doc.id)).toEqual({
      success: false,
      error: "unsupported",
      reason: "credit_note",
    });
  });
});
