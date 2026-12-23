import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import {
  draftTotalsOf,
  prepareLineReplacement,
  createDraftExpenseInputSchema,
} from "@/lib/expenses/draft-expenses";
import { createDraftInvoice } from "@/lib/invoicing/draft-invoices";

// The draft lines of invoices and expenses use the strict line check: no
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
    it.each(BAD)("is refused as %j by every draft path", async (value) => {
      const items = [line({ [field]: value })];
      expect(draftTotalsOf(items, false)).toBeNull();
      expect(() => prepareLineReplacement(items as never)).toThrow();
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

describe("draft expense lines", () => {
  const parse = (items: unknown[]) =>
    createDraftExpenseInputSchema.safeParse({
      expenseDate: "2026-04-13",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      supplierInvoiceNumber: "",
      contactName: "",
      contactVatNumber: "",
      description: "",
      notes: "",
      items,
    });

  it("keeps 0 and '0' as 0", () => {
    const parsed = parse([line({ taxRate: 0, unitPrice: "0", quantity: "0" })]);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.items[0]).toMatchObject({
      taxRate: "0",
      unitPrice: "0",
      quantity: "0",
    });
  });

  it("leaves taxAmount out as 'work it out' but refuses an empty one", () => {
    expect(parse([line()]).success).toBe(true);
    expect(parse([line({ taxAmount: "4.80" })]).success).toBe(true);
    expect(parse([line({ taxAmount: "" })]).success).toBe(false);
    expect(parse([line({ taxAmount: null })]).success).toBe(false);
  });

  it("totals lines the way the save does", () => {
    expect(draftTotalsOf([line()], false)).toEqual({
      subtotal: "20.00",
      taxAmount: "4.80",
      total: "24.80",
    });
  });
});
