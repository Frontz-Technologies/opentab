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
import { expenseAttachments } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, getSessionMock, storage } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  storage: {
    generateTempId: vi.fn(),
    storeTempFile: vi.fn(),
    deleteTempFile: vi.fn(),
    moveTempToExpense: vi.fn(),
    deleteStoredFile: vi.fn(),
    storeExpenseFile: vi.fn(),
    getFile: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({ recordActivity: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => storage);

import { addReceiptToExpense } from "@/app/(app)/expenses/actions";

const pdf = Buffer.from("%PDF-1.4 typed receipt");

describe("addReceiptToExpense", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let n = 0;
  const db = () => dbHolder.current;
  const sessionFor = (org: string, role = "owner") => ({
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role,
    org: { id: org, defaultCurrency: "EUR", countryCode: "GR" },
  });
  const claim = (org = orgId) =>
    JSON.stringify({
      tempId: "t1",
      filePath: `${org}/expenses/tmp/t1.pdf`,
      fileName: "receipt.pdf",
      mimeType: "application/pdf",
      fileSize: pdf.length,
      fileHash: "client-says-this",
    });
  const filesOf = (expenseId: string) =>
    db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expenseId));

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  beforeEach(async () => {
    for (const fn of Object.values(storage)) fn.mockReset();
    orgId = await seedOrg(db(), `receipt-${(n += 1)}-${randomUUID()}`);
    getSessionMock.mockResolvedValue(sessionFor(orgId));
    storage.getFile.mockResolvedValue(pdf);
    storage.deleteTempFile.mockResolvedValue(undefined);
    storage.deleteStoredFile.mockResolvedValue(undefined);
    storage.storeExpenseFile.mockImplementation(
      async (org: string, exp: string, id: string, _b: Buffer, ext: string) =>
        `${org}/expenses/${exp}/${id}.${ext}`,
    );
  });

  it("attaches the uploaded file to the expense and leaves the temp copy for the sweep, so a repeat can find the file", async () => {
    const e = await seedExpense(db(), orgId);
    expect(await addReceiptToExpense(e.id, claim())).toEqual({
      success: true,
    });
    const rows = await filesOf(e.id);
    expect(rows).toHaveLength(1);
    // The hash comes from the stored bytes, not from the client.
    expect(rows[0].fileHash).not.toBe("client-says-this");
    expect(storage.deleteTempFile).not.toHaveBeenCalled();
  });

  it("keeps the temp file when the file is refused, so the form can still save it", async () => {
    const e = await seedExpense(db(), orgId);
    const other = await seedExpense(db(), orgId);
    await addReceiptToExpense(other.id, claim());
    storage.deleteTempFile.mockClear();
    expect(await addReceiptToExpense(e.id, claim())).toEqual({
      success: false,
      error: { attachment: ["usedElsewhere"] },
    });
    expect(storage.deleteTempFile).not.toHaveBeenCalled();
    expect(await filesOf(e.id)).toHaveLength(0);
  });

  it('answers "already" when the same file is added again, with no second copy', async () => {
    const e = await seedExpense(db(), orgId);
    expect(await addReceiptToExpense(e.id, claim())).toEqual({
      success: true,
    });
    expect(await addReceiptToExpense(e.id, claim())).toEqual({
      success: true,
      already: true,
    });
    expect(await filesOf(e.id)).toHaveLength(1);
  });

  it("refuses an expense of another organisation and leaves the temp file", async () => {
    const orgB = await seedOrg(db(), `receipt-b-${randomUUID()}`);
    const foreign = await seedExpense(db(), orgB);
    expect(await addReceiptToExpense(foreign.id, claim())).toEqual({
      success: false,
      error: { attachment: ["notFound"] },
    });
    expect(await addReceiptToExpense("not-a-uuid", claim())).toEqual({
      success: false,
      error: { attachment: ["notFound"] },
    });
    expect(await filesOf(foreign.id)).toHaveLength(0);
    expect(storage.deleteTempFile).not.toHaveBeenCalled();
  });

  it("refuses a temp key of another organisation", async () => {
    const e = await seedExpense(db(), orgId);
    expect(await addReceiptToExpense(e.id, claim("other-org"))).toEqual({
      success: false,
      error: { attachment: ["attachmentInvalid"] },
    });
    expect(await filesOf(e.id)).toHaveLength(0);
  });

  it("is refused for an accountant", async () => {
    const e = await seedExpense(db(), orgId);
    getSessionMock.mockResolvedValue(sessionFor(orgId, "accountant"));
    expect(await addReceiptToExpense(e.id, claim())).toEqual({
      success: false,
      error: { _: ["forbidden"] },
    });
  });

  it('answers "already" on a repeat that fills the tenth place', async () => {
    const e = await seedExpense(db(), orgId);
    for (let i = 0; i < 9; i++) {
      await db()
        .insert(expenseAttachments)
        .values({
          expenseId: e.id,
          filePath: `${orgId}/expenses/${e.id}/f${i}.pdf`,
          fileName: `f${i}.pdf`,
          mimeType: "application/pdf",
          fileSize: 5,
          fileHash: `${i}`.repeat(64),
        });
    }
    expect(await addReceiptToExpense(e.id, claim())).toEqual({
      success: true,
    });
    expect(await addReceiptToExpense(e.id, claim())).toEqual({
      success: true,
      already: true,
    });
    expect(await filesOf(e.id)).toHaveLength(10);
  });

  it("adds the file once when two calls arrive together", async () => {
    const e = await seedExpense(db(), orgId);
    const results = await Promise.all([
      addReceiptToExpense(e.id, claim()),
      addReceiptToExpense(e.id, claim()),
    ]);
    expect(results.every((r) => r.success)).toBe(true);
    expect(results.filter((r) => "already" in r)).toHaveLength(1);
    expect(await filesOf(e.id)).toHaveLength(1);
  });
});
