import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseAttachments,
  expenses,
  jobOutbox,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder, storage } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  storage: { deleteStoredFile: vi.fn() },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/expenses/file-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/expenses/file-storage")>()),
  ...storage,
}));
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { applyChecked, resolveFlag } from "@/lib/documents";
import { typedDoc } from "@/app/(app)/expenses/typed-expense";
import { prepareDraftExpense } from "@/lib/expenses";

describe("suggestion card on a typed expense (no record)", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());
  beforeEach(() => {
    storage.deleteStoredFile.mockReset();
    storage.deleteStoredFile.mockResolvedValue(undefined);
  });

  const newOrg = () => seedOrg(db(), `typed-card-${(n += 1)}-${randomUUID()}`);

  /** What a person types: 124.00, number TPY12 (or none), tax ID 123456789. */
  const typed = (org: string, number = "TPY12") =>
    prepareDraftExpense(dbHolder.current, org, {
      categoryId: "",
      expenseDate: "2026-03-10",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      supplierInvoiceNumber: number,
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      paymentDate: "",
      description: "",
      notes: "",
      items: [
        {
          sortOrder: 0,
          name: "Item",
          description: "",
          quantity: "1",
          unitPrice: "100.00",
          taxRate: "24.00",
        },
      ],
    });

  const file = (expenseId: string, hash: string, path: string) =>
    db()
      .insert(expenseAttachments)
      .values({
        expenseId,
        filePath: path,
        fileName: `${hash.slice(0, 4)}.pdf`,
        mimeType: "application/pdf",
        fileSize: 10,
        fileHash: hash,
      });

  /** An older expense with no number; the typed one has TPY12: `{ older, draft, flag }`. */
  async function seedCard(org: string, olderNumber: string | null = null) {
    const older = await seedExpense(db(), org, {
      supplierInvoiceNumber: olderNumber,
    });
    const saved = await applyChecked(
      dbHolder.current,
      org,
      typedDoc(org, await typed(org, olderNumber ? "" : "TPY12"), "GR"),
      { idempotencyKey: `form:${randomUUID()}`, separate: false },
    );
    if (saved.kind !== "saved") throw new Error("not saved");
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    return { older, draftId: saved.id, flag };
  }

  const expensesOf = (org: string) =>
    db().select().from(expenses).where(eq(expenses.orgId, org));
  const filesOf = (expenseId: string) =>
    db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expenseId));

  it("SC-5 Same document deletes the typed expense and moves its files to the older one", async () => {
    const org = await newOrg();
    const { older, draftId, flag } = await seedCard(org);
    await file(draftId, "a".repeat(64), `${org}/expenses/a.pdf`);
    await file(draftId, "b".repeat(64), `${org}/expenses/b.pdf`);
    await file(older.id, "b".repeat(64), `${org}/expenses/older-b.pdf`);

    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "resolved",
    });

    expect((await expensesOf(org)).map((e) => e.id)).toEqual([older.id]);
    const held = await filesOf(older.id);
    expect(held.map((f) => f.fileHash).sort()).toEqual([
      "a".repeat(64),
      "b".repeat(64),
    ]);
    // The older expense keeps its own copy of the shared file.
    expect(held.find((f) => f.fileHash === "b".repeat(64))?.filePath).toBe(
      `${org}/expenses/older-b.pdf`,
    );
    const [after] = await expensesOf(org);
    expect(after).toMatchObject({
      total: older.total,
      taxAmount: older.taxAmount,
    });
    expect(await db().select().from(jobOutbox)).toHaveLength(0);
    // The bytes of the dropped copy are deleted, the moved file's are not.
    expect(storage.deleteStoredFile).toHaveBeenCalledTimes(1);
    expect(storage.deleteStoredFile).toHaveBeenCalledWith(
      `${org}/expenses/b.pdf`,
    );
    const [closed] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(closed?.status).not.toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("SC-5 copies the typed invoice number into the older expense when it has none", async () => {
    const org = await newOrg();
    const { older, flag } = await seedCard(org, null);
    await resolveFlag(org, flag.id, "same_document");
    const [after] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, older.id));
    expect(after.supplierInvoiceNumber).toBe("TPY12");
  });

  it("SC-5 moves every file the older one lacks, even past the cap of ten", async () => {
    const org = await newOrg();
    const { older, draftId, flag } = await seedCard(org);
    for (let i = 0; i < 9; i++) {
      await file(older.id, String(i).repeat(64), `${org}/expenses/o${i}.pdf`);
    }
    await file(draftId, "a".repeat(64), `${org}/expenses/a.pdf`);
    await file(draftId, "b".repeat(64), `${org}/expenses/b.pdf`);

    await resolveFlag(org, flag.id, "same_document");

    expect(await filesOf(older.id)).toHaveLength(11);
    expect(storage.deleteStoredFile).not.toHaveBeenCalled();
  });

  it("SC-5 copying the number moves the version, so a stale edit form is refused", async () => {
    const org = await newOrg();
    const { older, flag } = await seedCard(org, null);
    await resolveFlag(org, flag.id, "same_document");
    const [after] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, older.id));
    expect(after.updatedAt.getTime()).toBeGreaterThan(
      older.updatedAt.getTime(),
    );
  });

  it("SC-5 keeps the older number when it has one", async () => {
    const org = await newOrg();
    const { older, flag } = await seedCard(org, "A-77");
    await resolveFlag(org, flag.id, "same_document");
    const [after] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, older.id));
    expect(after.supplierInvoiceNumber).toBe("A-77");
  });

  it("SC-6 refuses Same document on an edited typed expense; the card stays, Different works", async () => {
    const org = await newOrg();
    const { draftId, flag } = await seedCard(org);
    await db()
      .update(expenses)
      .set({ updatedAt: new Date(Date.now() + 5000) })
      .where(eq(expenses.id, draftId));

    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "unsupported",
      reason: "draft_edited",
    });
    expect(await expensesOf(org)).toHaveLength(2);
    const [still] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(still.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);

    expect(await resolveFlag(org, flag.id, "different")).toEqual({
      kind: "dismissed",
    });
    expect(await expensesOf(org)).toHaveLength(2);
  });

  it("SC-7 a second Same document is not_found, and another organisation cannot press it", async () => {
    const org = await newOrg();
    const other = await newOrg();
    const { flag } = await seedCard(org);
    expect(await resolveFlag(other, flag.id, "same_document")).toEqual({
      kind: "not_found",
    });
    expect(await expensesOf(org)).toHaveLength(2);
    expect((await resolveFlag(org, flag.id, "same_document")).kind).toBe(
      "resolved",
    );
    expect(await resolveFlag(org, flag.id, "same_document")).toEqual({
      kind: "not_found",
    });
  });
});
