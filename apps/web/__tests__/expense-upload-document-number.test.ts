import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb } from "@opentab/db/test-utils";
import { seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, getSessionMock, extractMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  extractMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/ai/settings", () => ({
  isReceiptExtractionEnabled: vi.fn().mockResolvedValue(true),
  getAiSettingsSecret: vi
    .fn()
    .mockResolvedValue({ apiKey: "k", model: "m", baseUrl: null }),
}));
vi.mock("@/lib/expenses/ai-extraction", () => ({
  extractReceiptData: extractMock,
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  generateTempId: () => "t1",
  storeTempFile: async (org: string) => `${org}/expenses/tmp/t1.pdf`,
  deleteTempFile: vi.fn(),
  deleteStoredFile: vi.fn(),
  getFile: vi.fn(),
  moveTempToExpense: vi.fn(),
}));

import { AiBudgetExceededError, AiConfigError } from "@/lib/ai-usage";
import { uploadAndExtractReceipt } from "@/app/(app)/expenses/actions";

describe("uploadAndExtractReceipt", () => {
  let teardown: () => Promise<void>;
  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("returns the number printed on the receipt", async () => {
    const orgId = await seedOrg(dbHolder.current, `upload-${randomUUID()}`);
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: { id: orgId, defaultCurrency: "EUR", countryCode: "GR" },
    });
    extractMock.mockResolvedValue({
      vendorName: "Supplier SA",
      vendorVat: null,
      documentNumber: "TPY12",
      date: "2026-03-10",
      totalAmount: "124.00",
      netAmount: "100.00",
      vatAmount: "24.00",
      currency: "EUR",
      description: null,
      categoryCode: null,
      lineItems: [],
    });
    const fd = new FormData();
    fd.set(
      "file",
      new File(["%PDF-1.4 receipt with a number"], "r.pdf", {
        type: "application/pdf",
      }),
    );
    const result = await uploadAndExtractReceipt(fd);
    expect(result).toMatchObject({
      success: true,
      extractedData: {
        documentNumber: "TPY12",
        netAmount: "100.00",
        vatAmount: "24.00",
      },
    });
  });

  describe("when the AI limit stops the read", () => {
    async function upload() {
      const orgId = await seedOrg(dbHolder.current, `limit-${randomUUID()}`);
      getSessionMock.mockResolvedValue({
        user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
        role: "owner",
        org: { id: orgId, defaultCurrency: "EUR", countryCode: "GR" },
      });
      const fd = new FormData();
      fd.set(
        "file",
        new File(["%PDF-1.4 receipt"], "r.pdf", { type: "application/pdf" }),
      );
      return uploadAndExtractReceipt(fd);
    }

    it("keeps the file and returns the budget code, which the form translates", async () => {
      extractMock.mockRejectedValue(new AiBudgetExceededError());
      expect(await upload()).toMatchObject({
        success: true,
        fileInfo: { filePath: expect.stringContaining("/expenses/tmp/") },
        extractedData: null,
        aiError: "ai_budget_exceeded",
      });
    });

    it("keeps the file and returns the config code when the chosen model has no price", async () => {
      extractMock.mockRejectedValue(new AiConfigError());
      expect(await upload()).toMatchObject({
        success: true,
        fileInfo: { filePath: expect.stringContaining("/expenses/tmp/") },
        extractedData: null,
        aiError: "ai_config",
      });
    });
  });
});
