import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { serialReentrantLock } from "./helpers/org-lock-stub";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenseAttachments,
  expenseCategories,
  expenseGroups,
  expenses,
} from "@opentab/db/schema";
import { createHash } from "crypto";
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
    getFile: vi.fn(),
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/expenses/file-storage", () => storage);

import {
  createExpense,
  uploadAndExtractReceipt,
} from "@/app/(app)/expenses/actions";

const pdf = Buffer.from("%PDF-1.4 new form");
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("png body"),
]);
const exe = Buffer.from("MZ\x90\x00 an executable");

const upload = (bytes: Buffer, name = "receipt.pdf") => {
  const fd = new FormData();
  fd.set("file", new File([new Uint8Array(bytes)], name));
  return uploadAndExtractReceipt(fd);
};

// The same file checks as on an existing expense: type from the bytes, size,
// not empty. The new expense form uploads first and attaches on save.
describe("the same file checks on the new expense form", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "new-form-files");
    await ctx.db
      .insert(expenseGroups)
      .values({ code: "other", nameEn: "Other" })
      .onConflictDoNothing();
    const [c] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "NF-1", name: "One" })
      .returning();
    categoryId = c.id;
  });
  afterAll(async () => teardown());

  beforeEach(() => {
    for (const fn of Object.values(storage)) fn.mockReset();
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: { id: orgId, defaultCurrency: "EUR", countryCode: "GR" },
    });
    storage.deleteTempFile.mockResolvedValue(undefined);
    storage.deleteStoredFile.mockResolvedValue(undefined);
    storage.generateTempId.mockReturnValue("t1");
    storage.storeTempFile.mockResolvedValue(`${orgId}/expenses/tmp/t1.pdf`);
    storage.moveTempToExpense.mockResolvedValue(`${orgId}/expenses/x.pdf`);
  });

  describe("upload", () => {
    it("takes a real PDF", async () => {
      const result = await upload(pdf);
      expect(result.success).toBe(true);
      expect(storage.storeTempFile).toHaveBeenCalledTimes(1);
    });

    it("stores a temp file under the detected type, not the name's", async () => {
      const result = await upload(png, "receipt.pdf");
      expect(storage.storeTempFile).toHaveBeenCalledWith(
        orgId,
        "t1",
        expect.anything(),
        "receipt.png",
      );
      expect(result).toMatchObject({
        success: true,
        fileInfo: { mimeType: "image/png", fileName: "receipt.pdf" },
      });
    });

    it("refuses a wrong type behind a right extension and stores nothing", async () => {
      expect(await upload(exe, "receipt.pdf")).toEqual({
        success: false,
        error: "type",
      });
      expect(storage.storeTempFile).not.toHaveBeenCalled();
    });

    it("refuses an empty file", async () => {
      expect(await upload(Buffer.alloc(0))).toEqual({
        success: false,
        error: "empty",
      });
      expect(storage.storeTempFile).not.toHaveBeenCalled();
    });

    it("refuses a file over 10 MiB", async () => {
      const big = Buffer.concat([
        Buffer.from("%PDF-"),
        Buffer.alloc(10 * 1024 * 1024),
      ]);
      expect(await upload(big)).toEqual({ success: false, error: "tooLarge" });
      expect(storage.storeTempFile).not.toHaveBeenCalled();
    });
  });

  describe("save", () => {
    const form = (attachment: object) => {
      const fd = new FormData();
      fd.set("attemptId", crypto.randomUUID());
      fd.set("categoryId", categoryId);
      fd.set("expenseDate", "2026-03-10");
      fd.set("currencyCode", "EUR");
      fd.set("usesInclusiveTax", "false");
      fd.set(
        "items",
        JSON.stringify([
          {
            sortOrder: 0,
            name: "Item",
            quantity: "1",
            unitPrice: "10.00",
            taxRate: "24.00",
          },
        ]),
      );
      fd.set("attachment", JSON.stringify(attachment));
      return fd;
    };
    // What the client sends back after the upload. It may lie.
    const claim = (over: Record<string, unknown> = {}) => ({
      filePath: `${orgId}/expenses/tmp/t1.pdf`,
      fileName: "receipt.pdf",
      mimeType: "application/pdf",
      fileSize: 5,
      fileHash: "client-says-this",
      ...over,
    });
    const countExpenses = async () =>
      (await dbHolder.current.select().from(expenses)).length;

    it("keeps the expense and says the file is not attached when storage fails", async () => {
      storage.getFile.mockResolvedValue(pdf);
      storage.moveTempToExpense.mockRejectedValue(new Error("storage down"));
      const before = await countExpenses();
      const result = await createExpense(form(claim()));
      expect(result).toMatchObject({ success: true, fileNotAttached: true });
      // One expense, so a retry by the user cannot make a second one.
      expect(await countExpenses()).toBe(before + 1);
    });

    it("refuses a stored file that is not a receipt, before anything is saved", async () => {
      storage.getFile.mockResolvedValue(exe);
      const before = await countExpenses();
      const result = await createExpense(form(claim()));
      expect(result).toEqual({
        success: false,
        error: { attachment: ["type"] },
      });
      expect(await countExpenses()).toBe(before);
      expect(storage.moveTempToExpense).not.toHaveBeenCalled();
      expect(storage.deleteTempFile).toHaveBeenCalledTimes(1);
    });

    it("refuses a stored file that cannot be read", async () => {
      storage.getFile.mockRejectedValue(new Error("gone"));
      const before = await countExpenses();
      expect(await createExpense(form(claim()))).toEqual({
        success: false,
        error: { attachment: ["attachmentInvalid"] },
      });
      expect(await countExpenses()).toBe(before);
    });

    it("refuses a file another expense holds by now, and keeps nothing of the save", async () => {
      const taken = Buffer.from("%PDF-1.4 held by another expense");
      const holder = await seedExpense(dbHolder.current, orgId);
      await dbHolder.current.insert(expenseAttachments).values({
        expenseId: holder.id,
        filePath: `${orgId}/expenses/${holder.id}.pdf`,
        fileName: "held.pdf",
        mimeType: "application/pdf",
        fileSize: taken.length,
        fileHash: createHash("sha256").update(taken).digest("hex"),
      });
      storage.getFile.mockResolvedValue(taken);
      const before = await countExpenses();
      expect(await createExpense(form(claim()))).toEqual({
        success: false,
        error: { attachment: ["usedElsewhere"] },
        expenseId: holder.id,
      });
      expect(await countExpenses()).toBe(before);
      expect(storage.deleteStoredFile).toHaveBeenCalledTimes(1);
    });

    it("attaches a real file, with type, size and hash read from its bytes", async () => {
      storage.getFile.mockResolvedValue(pdf);
      // The client claims another type and size: the stored bytes decide.
      const result = await createExpense(
        form(claim({ mimeType: "image/png", fileSize: 5 })),
      );
      expect(result.success).toBe(true);
      const [row] = await dbHolder.current
        .select()
        .from(expenseAttachments)
        .where(eq(expenseAttachments.fileName, "receipt.pdf"));
      expect(row.mimeType).toBe("application/pdf");
      expect(row.fileSize).toBe(pdf.length);
      expect(row.fileHash).toMatch(/^[0-9a-f]{64}$/);
    });
  });
});
