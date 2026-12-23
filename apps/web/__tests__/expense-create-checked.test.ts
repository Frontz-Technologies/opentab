import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { randomUUID, createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTranslator } from "next-intl";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenseAttachments,
  expenseCategories,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import en from "../messages/en.json";
import { seedExpense, seedOrg, storedRow } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder, getSessionMock, storage, lockHolder, extractMock } =
  vi.hoisted(() => ({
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
    lockHolder: { fail: false },
    extractMock: vi.fn(),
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
vi.mock("@/lib/ai/settings", () => ({
  isReceiptExtractionEnabled: vi.fn().mockResolvedValue(true),
  getAiSettingsSecret: vi.fn().mockResolvedValue({
    apiKey: "k",
    model: "m",
    baseUrl: null,
    keySource: "deployment",
  }),
}));
vi.mock("@/lib/expenses/ai-extraction", () => ({
  extractReceiptData: extractMock,
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
  getFormatter: async () => ({
    dateTime: (d: Date, o: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", o).format(d),
  }),
}));
vi.mock("@/lib/documents/lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/documents/lock")>();
  const serial = serialReentrantLock();
  return {
    ...actual,
    withOrgLock: <T>(orgId: string, fn: () => Promise<T>) => {
      if (lockHolder.fail)
        return Promise.reject(new actual.OrgLockTimeoutError());
      return serial(orgId, fn);
    },
  };
});

import { AiBudgetExceededError } from "@/lib/ai-usage";
import {
  createExpense,
  uploadAndExtractReceipt,
} from "@/app/(app)/expenses/actions";

const pdf = Buffer.from("%PDF-1.4 typed save");

describe("createExpense checks a typed expense", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;
  let n = 0;
  const db = () => dbHolder.current;

  const sessionFor = (org: string, role = "owner") => ({
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role,
    org: { id: org, defaultCurrency: "EUR", countryCode: "GR" },
  });

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  /** A fresh org per test, with one category. */
  beforeEach(async () => {
    for (const fn of Object.values(storage)) fn.mockReset();
    lockHolder.fail = false;
    orgId = await seedOrg(db(), `typed-${(n += 1)}-${randomUUID()}`);
    const [c] = await db()
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "T-1", name: "One" })
      .returning();
    categoryId = c.id;
    getSessionMock.mockResolvedValue(sessionFor(orgId));
    storage.deleteTempFile.mockResolvedValue(undefined);
    storage.deleteStoredFile.mockResolvedValue(undefined);
    storage.moveTempToExpense.mockResolvedValue(`${orgId}/expenses/x.pdf`);
  });

  /** 100.00 + 24% = 124.00, number TPY12, tax ID 123456789. */
  const form = (
    attemptId: string | null,
    over: Record<string, string> = {},
    attachment?: object,
  ) => {
    const fd = new FormData();
    if (attemptId) fd.set("attemptId", attemptId);
    fd.set("categoryId", categoryId);
    fd.set("expenseDate", "2026-03-10");
    fd.set("currencyCode", "EUR");
    fd.set("usesInclusiveTax", "false");
    fd.set("supplierInvoiceNumber", "TPY12");
    fd.set("contactName", "Supplier SA");
    fd.set("contactVatNumber", "123456789");
    fd.set(
      "items",
      JSON.stringify([
        {
          sortOrder: 0,
          name: "Item",
          quantity: "1",
          unitPrice: "100.00",
          taxRate: "24.00",
        },
      ]),
    );
    if (attachment) fd.set("attachment", JSON.stringify(attachment));
    for (const [k, v] of Object.entries(over)) fd.set(k, v);
    return fd;
  };
  const claim = () => ({
    filePath: `${orgId}/expenses/tmp/t1.pdf`,
    fileName: "receipt.pdf",
    mimeType: "application/pdf",
    fileSize: 5,
    fileHash: "client-says-this",
  });
  const count = async (org = orgId) =>
    (await db().select().from(expenses).where(eq(expenses.orgId, org))).length;

  it("saves an expense with the receipt of an upload the AI limit stopped", async () => {
    storage.generateTempId.mockReturnValue("t1");
    storage.storeTempFile.mockResolvedValue(`${orgId}/expenses/tmp/t1.pdf`);
    storage.getFile.mockResolvedValue(pdf);
    extractMock.mockRejectedValue(new AiBudgetExceededError());
    const up = new FormData();
    up.set("file", new File([pdf], "receipt.pdf", { type: "application/pdf" }));
    const uploaded = await uploadAndExtractReceipt(up);
    expect(uploaded).toMatchObject({
      success: true,
      extractedData: null,
      aiError: "ai_budget_exceeded",
    });
    if (!uploaded.success) return;

    const saved = await createExpense(
      form(randomUUID(), {}, uploaded.fileInfo),
    );
    expect(saved).toMatchObject({ success: true });
    const rows = await db()
      .select()
      .from(expenseAttachments)
      .innerJoin(expenses, eq(expenses.id, expenseAttachments.expenseId))
      .where(eq(expenses.orgId, orgId));
    expect(rows).toHaveLength(1);
    expect(storage.moveTempToExpense).toHaveBeenCalled();
  });

  it("needs an attempt id", async () => {
    const result = await createExpense(form(null));
    expect(result.success).toBe(false);
    expect(await count()).toBe(0);
  });

  it("saves under the attempt's key", async () => {
    const id = randomUUID();
    const result = await createExpense(form(id));
    expect(result).toMatchObject({ success: true });
    const [row] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(row.importIdempotencyKey).toBe(`form:${id}`);
  });

  it("answers a second submit of the same attempt with the same expense, before it reads the file", async () => {
    const id = randomUUID();
    storage.getFile.mockResolvedValue(pdf);
    const first = await createExpense(form(id, {}, claim()));
    expect(first).toMatchObject({ success: true });
    // The first call moved the temp file: reading it again would fail.
    storage.getFile.mockRejectedValue(new Error("gone"));
    storage.moveTempToExpense.mockClear();
    const second = await createExpense(form(id, {}, claim()));
    expect(second).toMatchObject({ success: true, replayed: true });
    expect(second.success && second.expense?.id).toBe(
      first.success && first.expense?.id,
    );
    expect(storage.moveTempToExpense).not.toHaveBeenCalled();
    expect(await count()).toBe(1);
  });

  it("shows the panel for a document that is already booked, and saves nothing", async () => {
    const booked = await seedExpense(db(), orgId);
    const result = await createExpense(form(randomUUID()));
    expect(result).toMatchObject({
      success: false,
      error: { _: ["alreadyRecorded"] },
      match: { kind: "same", intro: "You already have this document." },
    });
    if (result.success || !("match" in result) || !result.match)
      throw new Error("no panel");
    expect(result.match.items).toHaveLength(1);
    expect(result.match.items[0]).toMatchObject({
      id: booked.id,
      type: "expense",
    });
    expect(result.match.items[0].title).toContain("TPY12");
    expect(await count()).toBe(1);
  });

  it("shows the panel for a document with the same number and another total", async () => {
    await seedExpense(db(), orgId);
    const fd = form(randomUUID());
    fd.set(
      "items",
      JSON.stringify([
        {
          sortOrder: 0,
          name: "Item",
          quantity: "1",
          unitPrice: "200.00",
          taxRate: "24.00",
        },
      ]),
    );
    const result = await createExpense(fd);
    expect(result).toMatchObject({
      success: false,
      match: {
        kind: "similar",
        intro: "You have a document with this number but other values.",
      },
    });
    expect(await count()).toBe(1);
  });

  it("saves a typed expense with no number although a booked one has a number, and shows no panel", async () => {
    await seedExpense(db(), orgId);
    const result = await createExpense(
      form(randomUUID(), { supplierInvoiceNumber: "" }),
    );
    expect(result).toMatchObject({ success: true });
    expect(result.success && "match" in result).toBe(false);
    expect(await count()).toBe(2);
  });

  it("saves it apart when the user says so", async () => {
    await seedExpense(db(), orgId);
    const result = await createExpense(form(randomUUID(), { separate: "1" }));
    expect(result).toMatchObject({ success: true });
    expect(await count()).toBe(2);
  });

  it("ignores a forged decision, expectation or key in the form", async () => {
    await seedExpense(db(), orgId);
    const id = randomUUID();
    const result = await createExpense(
      form(id, {
        resolve: "new",
        expect: "new",
        key: "doc:x",
        idempotencyKey: "doc:x",
      }),
    );
    expect(result).toMatchObject({
      success: false,
      error: { _: ["alreadyRecorded"] },
    });
    expect(await count()).toBe(1);
  });

  it("says the system is busy when the organisation's turn does not come, and saves nothing", async () => {
    const id = randomUUID();
    lockHolder.fail = true;
    const result = await createExpense(form(id));
    expect(result).toEqual({ success: false, error: { _: ["busy"] } });
    expect(await count()).toBe(0);
    lockHolder.fail = false;
    expect(await createExpense(form(id))).toMatchObject({ success: true });
    expect(await count()).toBe(1);
  });

  it("does not replay the attempt of another organisation", async () => {
    const id = randomUUID();
    await createExpense(form(id));
    const orgB = await seedOrg(db(), `typed-b-${randomUUID()}`);
    const [c] = await db()
      .insert(expenseCategories)
      .values({ orgId: orgB, groupCode: "other", code: "B-1", name: "B" })
      .returning();
    getSessionMock.mockResolvedValue(sessionFor(orgB));
    categoryId = c.id;
    const result = await createExpense(form(id));
    expect(result).toMatchObject({ success: true });
    expect(result.success && "replayed" in result).toBe(false);
    expect(await count(orgB)).toBe(1);
  });

  it("is refused for an accountant", async () => {
    getSessionMock.mockResolvedValue(sessionFor(orgId, "accountant"));
    expect(await createExpense(form(randomUUID()))).toEqual({
      success: false,
      error: { _: ["forbidden"] },
    });
  });

  it("keeps one copy of a file the linked waiting record already brought", async () => {
    const hash = createHash("sha256").update(pdf).digest("hex");
    await storedRow(db(), orgId, {
      filePath: `${orgId}/sources/r.pdf`,
      fileName: "r.pdf",
      mimeType: "application/pdf",
      fileSize: pdf.length,
      contentSha256: hash,
    });
    storage.getFile.mockResolvedValue(pdf);
    const result = await createExpense(form(randomUUID(), {}, claim()));
    expect(result).toMatchObject({ success: true });
    const rows = await db()
      .select()
      .from(expenseAttachments)
      .where(
        eq(
          expenseAttachments.expenseId,
          (result as { expense: { id: string } }).expense.id,
        ),
      );
    expect(rows).toHaveLength(1);
    // Only the copy this save moved goes; the record keeps its own file.
    expect(storage.deleteStoredFile.mock.calls).toEqual([
      [`${orgId}/expenses/x.pdf`],
    ]);
  });

  it("puts a linked waiting record back to waiting when the file is refused, and the same attempt saves again", async () => {
    const waiting = await storedRow(db(), orgId);
    const taken = Buffer.from("%PDF-1.4 held elsewhere");
    const holder = await seedExpense(db(), orgId, {
      supplierInvoiceNumber: "OTHER",
    });
    await db()
      .insert(expenseAttachments)
      .values({
        expenseId: holder.id,
        filePath: `${orgId}/expenses/${holder.id}.pdf`,
        fileName: "held.pdf",
        mimeType: "application/pdf",
        fileSize: taken.length,
        fileHash: createHash("sha256").update(taken).digest("hex"),
      });
    storage.getFile.mockResolvedValue(taken);
    const id = randomUUID();
    const refused = await createExpense(form(id, {}, claim()));
    expect(refused).toMatchObject({
      success: false,
      error: { attachment: ["usedElsewhere"] },
    });
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, waiting.id));
    expect(row).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      matchedExpenseId: null,
    });
    // Without the file, the same attempt saves and links the record again.
    const again = await createExpense(form(id));
    expect(again).toMatchObject({ success: true });
    const [linked] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, waiting.id));
    expect(linked.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
  });
});
