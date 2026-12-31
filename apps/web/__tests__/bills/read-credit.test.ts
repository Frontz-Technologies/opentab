import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ extract: vi.fn() }));
vi.mock("@/lib/ai/settings", () => ({
  isReceiptExtractionEnabled: async () => true,
  getAiSettingsSecret: async () => ({ apiKey: "k", model: "m" }),
}));
vi.mock("@/lib/expenses/ai-extraction", () => ({
  extractReceiptData: h.extract,
}));

const { readReceipt } = await import("@/lib/expenses/read-receipt");

const read = (documentType: string) => {
  h.extract.mockResolvedValue({
    documentType,
    totalAmount: "62.00",
    lineItems: [],
  });
  // No categories, and no supplier to match: the scope answers an empty list.
  return readReceipt(async () => [] as never, "org", {
    bytes: Buffer.from("%PDF-1.4"),
    mimeType: "application/pdf",
  });
};

describe("what the form learns about a read file", () => {
  it("says when it is a credit note", async () => {
    expect((await read("credit_note")).creditNote).toBe(true);
    expect((await read("invoice")).creditNote).toBeUndefined();
  });
});
