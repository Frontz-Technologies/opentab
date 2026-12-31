import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { createDraftInvoice } from "@/lib/invoicing/draft-invoices";

// The draft lines of invoices use the strict line check: no
// default fills an empty quantity, price or rate.

const line = (over: Record<string, unknown> = {}) => ({
  sortOrder: 0,
  name: "Paper",
  quantity: "2",
  unitPrice: "10",
  taxRate: "24",
  ...over,
});

const BAD = ["", " ", null, undefined, "abc", "-1", "1.00001"];

describe.each(["quantity", "unitPrice", "taxRate"])(
  "draft line %s",
  (field) => {
    it.each(BAD)("is refused as %j by the invoice draft", async (value) => {
      const items = [line({ [field]: value })];
      await expect(
        createDraftInvoice("org-1", {
          contactId: "11111111-1111-4111-8111-111111111111",
          issueDate: "2026-04-13",
          items,
        } as never),
      ).rejects.toThrow();
    });
  },
);
