import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { mkdtemp, mkdir, writeFile, rm, access, readFile } from "fs/promises";
import { tmpdir } from "os";
import { Readable } from "stream";
import { join } from "path";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  expenses,
  expenseAttachments,
  expenseGroups,
  expenseCategories,
} from "@opentab/db/schema";

// The attachment a client sends with createExpense, and the key handed to
// cleanupTempAttachment, are client input. They must name a temp file of the
// caller's own org, with the local backend and with S3.

const { dbHolder, getSessionMock, sendMock, getSignedUrlMock } = vi.hoisted(
  () => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getSessionMock: vi.fn(),
    sendMock: vi.fn(),
    getSignedUrlMock: vi.fn(),
  }),
);

async function loadModules() {
  vi.resetModules();
  vi.doMock("@/lib/db", () => ({
    get db() {
      return dbHolder.current;
    },
  }));
  vi.doMock("@/lib/session", () => ({ getSession: getSessionMock }));
  // PGlite has one connection, so the real advisory lock is not available.
  vi.doMock("@/lib/documents/lock", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
    withOrgLock: (
      await import("../helpers/org-lock-stub")
    ).serialReentrantLock(),
  }));
  vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
  vi.doMock("@/lib/expenses/category-seed", () => ({
    ensureCategoriesSeeded: vi.fn().mockResolvedValue(undefined),
  }));
  vi.doMock("@/lib/actions/ai-settings", () => ({
    isReceiptExtractionEnabled: vi.fn().mockResolvedValue(false),
    getAiSettingsSecret: vi.fn().mockResolvedValue(null),
  }));
  vi.doMock("@/lib/storage/s3-client", () => ({
    s3Client: { send: sendMock },
    BUCKET: "test-bucket",
    S3_PUBLIC_ENDPOINT: undefined,
  }));
  vi.doMock("@aws-sdk/s3-request-presigner", () => ({
    getSignedUrl: getSignedUrlMock,
  }));
  const actions = await import("@/app/(app)/expenses/actions");
  const route = await import("@/app/api/files/[...path]/route");
  return { actions, GET: route.GET };
}

describe("expense attachment storage keys", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  let categoryA: string;
  let root: string;
  let uploads: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [a] = await ctx.db
      .insert(organisations)
      .values({ name: "Org A", slug: "org-a-keys", countryCode: "GR" })
      .returning();
    const [b] = await ctx.db
      .insert(organisations)
      .values({ name: "Org B", slug: "org-b-keys", countryCode: "GR" })
      .returning();
    orgA = a.id;
    orgB = b.id;
    await ctx.db
      .insert(expenseGroups)
      .values({ code: "other", nameEn: "Other" })
      .onConflictDoNothing();
    const [cat] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId: orgA, groupCode: "other", code: "KEYS", name: "Cat" })
      .returning();
    categoryA = cat.id;
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "opentab-attachment-keys-"));
    uploads = join(root, "uploads");
    await mkdir(uploads, { recursive: true });
    vi.stubEnv("UPLOADS_DIR", uploads);
    getSessionMock.mockReset();
    getSessionMock.mockResolvedValue(session(orgA));
    sendMock.mockReset();
    sendMock.mockResolvedValue({});
    getSignedUrlMock.mockReset();
    getSignedUrlMock.mockResolvedValue("https://s3.example.com/signed");
    await dbHolder.current.delete(expenses);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  function session(orgId: string) {
    return {
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: { id: orgId, name: "Org", countryCode: "GR" },
    };
  }

  function formData(attachment?: string): FormData {
    const fd = new FormData();
    fd.set("attemptId", crypto.randomUUID());
    fd.set("expenseDate", "2026-04-02");
    fd.set("currencyCode", "EUR");
    fd.set("categoryId", categoryA);
    fd.set(
      "items",
      JSON.stringify([
        {
          sortOrder: 0,
          name: "Item",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "0.00",
        },
      ]),
    );
    if (attachment !== undefined) fd.set("attachment", attachment);
    return fd;
  }

  function attachmentFor(filePath: string): string {
    return JSON.stringify({
      tempId: "tmp_x",
      filePath,
      fileName: "receipt.pdf",
      mimeType: "application/pdf",
      fileSize: 5,
      fileHash: "a".repeat(64),
    });
  }

  async function exists(path: string): Promise<boolean> {
    return access(path).then(
      () => true,
      () => false,
    );
  }

  async function expenseCount(orgId: string): Promise<number> {
    const rows = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    return rows.length;
  }

  describe("local backend", () => {
    beforeEach(() => {
      vi.stubEnv("S3_ENDPOINT", "");
    });

    it("uploads a receipt, creates the expense, opens the file and cleans up", async () => {
      const { actions, GET } = await loadModules();

      const upload = new FormData();
      upload.set(
        "file",
        new File(["%PDF-1.4 receipt-bytes"], "Receipt.PDF", {
          type: "application/pdf",
        }),
      );
      const uploaded = await actions.uploadAndExtractReceipt(upload);
      if (!uploaded.success) throw new Error("upload failed");
      const tempKey = uploaded.fileInfo.filePath;
      expect(tempKey).toMatch(
        new RegExp(`^${orgA}/expenses/tmp/tmp_[0-9a-f-]+\\.pdf$`),
      );
      expect(await exists(join(uploads, tempKey))).toBe(true);

      const created = await actions.createExpense(
        formData(JSON.stringify(uploaded.fileInfo)),
      );
      if (!created.success || !created.expense) throw new Error("not created");
      const [attachment] = await dbHolder.current
        .select()
        .from(expenseAttachments)
        .where(eq(expenseAttachments.expenseId, created.expense.id));
      expect(attachment.filePath).toBe(
        `${orgA}/expenses/${created.expense.id}.pdf`,
      );
      expect(await exists(join(uploads, tempKey))).toBe(false);

      const res = await GET(new NextRequest("http://localhost/api/files/x"), {
        params: Promise.resolve({ path: attachment.filePath.split("/") }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("%PDF-1.4 receipt-bytes");
    });

    it("cleans up a temp file of the caller's org", async () => {
      const { actions } = await loadModules();
      const dir = join(uploads, orgA, "expenses", "tmp");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "tmp_a.pdf"), "x");

      const result = await actions.cleanupTempAttachment(
        `${orgA}/expenses/tmp/tmp_a.pdf`,
      );
      expect(result).toEqual({ success: true });
      expect(await exists(join(dir, "tmp_a.pdf"))).toBe(false);
    });

    it("keeps files when cleanupTempAttachment gets a key that leaves the temp folder", async () => {
      const { actions } = await loadModules();
      await mkdir(join(uploads, orgA, "expenses"), { recursive: true });
      const inside = join(uploads, orgA, "expenses", "keep.pdf");
      const outside = join(root, "file");
      await writeFile(inside, "x");
      await writeFile(outside, "x");

      for (const key of [
        "x/tmp/../../file",
        "../file",
        `${orgA}/expenses/tmp/../keep.pdf`,
        `${orgA}/expenses/keep.pdf`,
        `${orgB}/expenses/tmp/tmp_a.pdf`,
      ]) {
        expect(await actions.cleanupTempAttachment(key)).toEqual({
          success: false,
        });
      }
      expect(await exists(inside)).toBe(true);
      expect(await exists(outside)).toBe(true);
    });

    it("does not create an expense or move a file for a path outside the caller's temp folder", async () => {
      const { actions } = await loadModules();
      const foreignDir = join(uploads, orgB, "expenses", "tmp");
      await mkdir(foreignDir, { recursive: true });
      const foreign = join(foreignDir, "tmp_b.pdf");
      await writeFile(foreign, "other-org");
      const outside = join(root, "outside.txt");
      await writeFile(outside, "outside");

      for (const key of [
        `${orgB}/expenses/tmp/tmp_b.pdf`,
        `${orgA}/expenses/tmp/../../../outside.txt`,
        `${orgA}/expenses/tmp/../../${orgB}/expenses/tmp/tmp_b.pdf`,
        "../outside.txt",
        outside,
      ]) {
        const result = await actions.createExpense(
          formData(attachmentFor(key)),
        );
        expect(result.success).toBe(false);
      }

      expect(await expenseCount(orgA)).toBe(0);
      expect(await readFile(foreign, "utf8")).toBe("other-org");
      expect(await readFile(outside, "utf8")).toBe("outside");
    });

    it("returns an error, not an exception, for a malformed attachment value", async () => {
      const { actions } = await loadModules();
      for (const value of [
        "not json",
        "null",
        "[]",
        "{}",
        JSON.stringify({ filePath: 5 }),
      ]) {
        const result = await actions.createExpense(formData(value));
        expect(result.success).toBe(false);
      }
      expect(await expenseCount(orgA)).toBe(0);
    });

    it("creates an expense when no attachment is sent", async () => {
      const { actions } = await loadModules();
      const result = await actions.createExpense(formData());
      expect(result.success).toBe(true);
      expect(await expenseCount(orgA)).toBe(1);
    });
  });

  describe("S3 backend", () => {
    beforeEach(() => {
      vi.stubEnv("S3_ENDPOINT", "http://minio:9000");
    });

    it("copies and deletes a temp key of the caller's org", async () => {
      const { actions } = await loadModules();
      const tempKey = `${orgA}/expenses/tmp/tmp_a.pdf`;
      // The save reads the stored bytes first, to check them again.
      sendMock.mockImplementation(async (command: object) =>
        command.constructor.name === "GetObjectCommand"
          ? { Body: Readable.from([Buffer.from("%PDF-1.4 stored")]) }
          : {},
      );
      const result = await actions.createExpense(
        formData(attachmentFor(tempKey)),
      );
      expect(result.success).toBe(true);
      const inputs = sendMock.mock.calls.map(
        (c) => (c[0] as { input: Record<string, string> }).input,
      );
      expect(inputs).toHaveLength(3);
      expect(inputs[0].Key).toBe(tempKey);
      expect(inputs[1].CopySource).toBe(`test-bucket/${tempKey}`);
      expect(inputs[2].Key).toBe(tempKey);
    });

    it("makes no S3 call and creates no expense for a foreign or malformed key", async () => {
      const { actions } = await loadModules();
      for (const key of [
        `${orgB}/expenses/tmp/tmp_b.pdf`,
        `${orgA}/expenses/tmp/../../${orgB}/expenses/x.pdf`,
        `${orgA}/expenses/other.pdf`,
        "some-other-bucket-key",
      ]) {
        const result = await actions.createExpense(
          formData(attachmentFor(key)),
        );
        expect(result.success).toBe(false);
        expect(await actions.cleanupTempAttachment(key)).toEqual({
          success: false,
        });
      }
      expect(sendMock).not.toHaveBeenCalled();
      expect(await expenseCount(orgA)).toBe(0);
    });
  });
});
