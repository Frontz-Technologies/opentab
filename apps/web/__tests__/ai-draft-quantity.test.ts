import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/invoicing/draft-invoices", () => ({
  createDraftInvoice: vi.fn(),
}));

import { createCreateDraftInvoiceTool } from "@/lib/ai/tools/create-draft-invoice";

const call = (...quantities: string[]) => ({
  contactId: "11111111-1111-4111-8111-111111111111",
  issueDate: "2026-12-20",
  items: quantities.map((quantity) => ({
    name: "Work",
    quantity,
    unitPrice: "10.00",
    taxRate: "24",
  })),
});
// The SDK reads the input with this schema before it asks the user to approve.
const check = (value: unknown) =>
  (
    createCreateDraftInvoiceTool("org-1") as unknown as {
      inputSchema: {
        validate: (v: unknown) => Promise<{ success: boolean; error?: Error }>;
      };
    }
  ).inputSchema.validate(value);

describe("the draft invoice tool and a quantity of 0", () => {
  it("refused before the approval card, with the line number", async () => {
    const r = await check(call("1", "0"));
    expect(r.success).toBe(false);
    expect(r.error?.message).toContain("Line 2");
  });

  it("a quantity above 0 passes", async () => {
    expect((await check(call("1", "0.5"))).success).toBe(true);
  });
});
