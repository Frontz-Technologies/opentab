import { describe, it, expect } from "vitest";
import { createDraftExpenseInputSchema } from "../lib/expenses/draft-expenses";
import { AMOUNT_TOO_LARGE_MESSAGE } from "../lib/entities/document-amounts";
import { expenseFieldsSchema } from "../lib/entities/expense";

const base = {
  categoryId: "",
  expenseDate: "2026-03-10",
  usesInclusiveTax: false,
};
const item = (over: Record<string, unknown> = {}) => ({
  name: "Fuel",
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "24",
  ...over,
});
const issues = (items: unknown[], extra: Record<string, unknown> = {}) => {
  const r = createDraftExpenseInputSchema.safeParse({
    ...base,
    ...extra,
    items,
  });
  return r.success
    ? null
    : r.error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      }));
};

describe("expense drafts: the amounts that are saved must fit", () => {
  it("loads, and accepts a draft that fits", () => {
    expect(issues([item()])).toBeNull();
    expect(expenseFieldsSchema.shape.items).toBeDefined();
  });

  it("refuses a line whose computed total is too large", () => {
    expect(
      issues([item({ quantity: "2", unitPrice: "5000000000.00" })]),
    ).toEqual([
      { path: "items.0.lineTotal", message: AMOUNT_TOO_LARGE_MESSAGE },
    ]);
  });

  it("refuses a line whose own tax amount makes the saved total too large", () => {
    const own = item({
      unitPrice: "9999999999.00",
      taxRate: "0",
      taxAmount: "1.00",
    });
    expect(issues([own])).toEqual([
      { path: "items.0.lineTotal", message: AMOUNT_TOO_LARGE_MESSAGE },
    ]);
  });

  it("accepts the same line when its own tax amount keeps the total at the limit", () => {
    expect(
      issues([
        item({ unitPrice: "9999999998.99", taxRate: "0", taxAmount: "1.00" }),
      ]),
    ).toBeNull();
  });

  it("does not use a recomputed tax for a line with its own tax amount", () => {
    // 24% of 9999999000.00 would not fit; the sent tax amount of 0.99 does.
    expect(
      issues([
        item({ unitPrice: "9999999000.00", taxRate: "24", taxAmount: "0.99" }),
      ]),
    ).toBeNull();
  });

  it("ignores an own tax amount when prices include VAT", () => {
    expect(
      issues(
        [
          item({
            unitPrice: "9999999999.99",
            taxRate: "24",
            taxAmount: "5000000000.00",
          }),
        ],
        {
          usesInclusiveTax: true,
        },
      ),
    ).toBeNull();
  });

  it("names the total when only the sum of own-tax lines is too large", () => {
    const row = item({
      unitPrice: "4900000000.00",
      taxRate: "0",
      taxAmount: "4900000000.00",
    });
    expect(issues([row, row])).toEqual([
      { path: "total", message: AMOUNT_TOO_LARGE_MESSAGE },
    ]);
  });
});
