import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseAttachments, organisations } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, storeMock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  storeMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeExpenseFile: storeMock,
  deleteStoredFile: vi.fn(),
}));

import { addFileToExpense } from "@/lib/expenses/expense-files";
import { DEMO_UPLOAD_LIMIT_BYTES, demoUploadFull } from "@/lib/demo";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

const pdf = (text: string) => Buffer.from(`%PDF-1.4 ${text}`);

describe("the file total of a demo organisation", () => {
  let teardown: () => Promise<void>;
  let db: TestDb;
  let demoOrg: string;
  let realOrg: string;

  /** Stored attachments that add up to `bytes` on an expense of the org. */
  async function fill(orgId: string, bytes: number) {
    const expense = await seedExpense(db, orgId);
    await db.insert(expenseAttachments).values({
      expenseId: expense.id,
      filePath: `${orgId}/x.pdf`,
      fileName: "x.pdf",
      mimeType: "application/pdf",
      fileSize: bytes,
      fileHash: "f".repeat(64),
    });
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    demoOrg = await seedOrg(db, "upload-demo");
    realOrg = await seedOrg(db, "upload-real");
    await db
      .update(organisations)
      .set({ isDemo: true })
      .where(eq(organisations.id, demoOrg));
    let n = 0;
    storeMock.mockImplementation(async () => `stored/${++n}.pdf`);
    await fill(demoOrg, DEMO_UPLOAD_LIMIT_BYTES - 100);
    await fill(realOrg, DEMO_UPLOAD_LIMIT_BYTES * 2);
  });
  afterAll(async () => teardown());

  it("has room up to the limit and not a byte over", async () => {
    expect(await demoUploadFull(db as never, demoOrg, 100)).toBe(false);
    expect(await demoUploadFull(db as never, demoOrg, 101)).toBe(true);
  });

  it("never refuses an organisation that is not a demo one", async () => {
    expect(await demoUploadFull(db as never, realOrg, 1_000_000)).toBe(false);
  });

  it("refuses a file on an expense of the demo organisation, and stores nothing", async () => {
    const expense = await seedExpense(db, demoOrg);
    const result = await addFileToExpense(demoOrg, expense.id, {
      bytes: pdf("x".repeat(200)),
      name: "a.pdf",
    });
    expect(result).toEqual({ kind: "refused", code: "demoStorage" });
    expect(storeMock).not.toHaveBeenCalled();
  });

  it("takes a file that fits, and any file on another organisation", async () => {
    const small = await seedExpense(db, demoOrg);
    expect(
      await addFileToExpense(demoOrg, small.id, {
        bytes: pdf("a"),
        name: "a.pdf",
      }),
    ).toMatchObject({ kind: "added" });
    const other = await seedExpense(db, realOrg);
    expect(
      await addFileToExpense(realOrg, other.id, {
        bytes: pdf("x".repeat(200)),
        name: "b.pdf",
      }),
    ).toMatchObject({ kind: "added" });
  });
});
