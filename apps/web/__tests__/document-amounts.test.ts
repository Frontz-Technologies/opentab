import { describe, it, expect } from "vitest";
import {
  amountOverflowOf,
  AMOUNT_TOO_LARGE_MESSAGE,
} from "@/lib/entities/document-amounts";
import { createInvoiceSchema } from "@/lib/entities/invoice";
import {
  createExpenseFormSchema,
  updateExpenseSchema,
} from "@/lib/entities/expense";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import {
  invoices,
  invoiceItems,
  expenses,
  expenseItems,
} from "@opentab/db/schema";

const MAX = "9999999999.99";
const line = (quantity: string, unitPrice: string, taxRate = "0") => ({
  sortOrder: 0,
  name: "Work",
  quantity,
  unitPrice,
  taxRate,
});

describe("amountOverflowOf: the stored amounts, not the operands", () => {
  it("fits at the largest amount, and refuses one cent more", () => {
    expect(amountOverflowOf([line("1", MAX)], false)).toBeNull();
    expect(amountOverflowOf([line("3", "3333333333.33")], false)).toBeNull();
    expect(amountOverflowOf([line("3", "3333333333.34")], false)).toEqual({
      lines: [0],
      total: false,
    });
  });

  it("refuses a line whose operands are each allowed", () => {
    expect(amountOverflowOf([line("2", "5000000000.00")], false)).toEqual({
      lines: [0],
      total: false,
    });
  });

  it("counts the tax of a price without VAT", () => {
    expect(amountOverflowOf([line("1", MAX, "0")], false)).toBeNull();
    expect(amountOverflowOf([line("1", MAX, "1")], false)).toEqual({
      lines: [0],
      total: false,
    });
  });

  it("a price with VAT included stores the price as the total", () => {
    expect(amountOverflowOf([line("1", MAX, "24")], true)).toBeNull();
    expect(amountOverflowOf([line("2", "5000000000.00", "24")], true)).toEqual({
      lines: [0],
      total: false,
    });
  });

  it("names the line, not the total, when a line is too large", () => {
    const r = amountOverflowOf(
      [line("1", "10.00"), line("2", "5000000000.00"), line("1", "5.00")],
      false,
    );
    expect(r).toEqual({ lines: [1], total: false });
  });

  it("names the total when only the sum is too large", () => {
    const two = [line("1", "6000000000.00"), line("1", "6000000000.00")];
    expect(amountOverflowOf(two, false)).toEqual({ lines: [], total: true });
    expect(amountOverflowOf(two, true)).toEqual({ lines: [], total: true });
  });

  it("names the total when only subtotal plus tax is too large", () => {
    const two = [
      line("1", "4900000000.00", "100"),
      line("1", "4900000000.00", "100"),
    ];
    expect(amountOverflowOf(two, false)).toEqual({ lines: [], total: true });
  });

  it("skips lines the line check already refuses", () => {
    expect(amountOverflowOf([line("", "5"), line("x", "1")], false)).toBeNull();
  });

  it("agrees with the save's own calculation", () => {
    for (const [q, p, r, inc] of [
      ["1.5", "6666666666.67", "0", false],
      ["1.5", "6666666666.66", "0", false],
      ["3", "3333333333.33", "0.01", false],
      ["7", "1428571428.57", "24", true],
    ] as const) {
      const out = calculateLineTotal({
        quantity: q,
        unitPrice: p,
        taxRate: r,
        usesInclusiveTax: inc,
      });
      const fits = [out.netAmount, out.taxAmount, out.lineTotal].every(
        (s) => Number(s) <= Number(MAX),
      );
      expect(amountOverflowOf([line(q, p, r)], inc) === null).toBe(fits);
    }
  });
});

describe("the stored columns are the ones the check protects", () => {
  it("every money column of a document and its lines is (12,2)", () => {
    const cols = [
      invoices.subtotal,
      invoices.taxAmount,
      invoices.total,
      invoiceItems.taxAmount,
      invoiceItems.lineTotal,
      expenses.subtotal,
      expenses.taxAmount,
      expenses.total,
      expenseItems.taxAmount,
      expenseItems.lineTotal,
    ] as unknown as Array<{ precision: number; scale: number }>;
    for (const c of cols) expect([c.precision, c.scale]).toEqual([12, 2]);
  });

  it("no column holds an amount converted to the base currency", () => {
    for (const table of [invoices, expenses])
      expect(Object.keys(table).filter((k) => /base|convert/i.test(k))).toEqual(
        [],
      );
  });
});

const invoice = {
  contactId: "11111111-1111-4111-8111-111111111111",
  issueDate: "2026-03-10",
  contactName: "Acme",
};
const expense = { categoryId: "c", expenseDate: "2026-03-10" };

function issuesOf(
  schema: { safeParse: (v: unknown) => { success: boolean; error?: any } },
  input: unknown,
) {
  const r = schema.safeParse(input);
  return r.success
    ? null
    : (r.error.issues as Array<{ path: unknown[]; message: string }>).map(
        (i) => ({ path: i.path.join("."), message: i.message }),
      );
}

describe.each([
  ["createInvoiceSchema", createInvoiceSchema, invoice],
  [
    "createExpenseFormSchema",
    createExpenseFormSchema,
    {
      ...expense,
      attemptId: "22222222-2222-4222-8222-222222222222",
    },
  ],
  ["updateExpenseSchema", updateExpenseSchema, expense],
])("%s", (_n, schema, base) => {
  it("accepts a line that fits", () => {
    expect(issuesOf(schema, { ...base, items: [line("1", MAX)] })).toBeNull();
  });

  it("refuses a line that is too large, at the line", () => {
    expect(
      issuesOf(schema, { ...base, items: [line("2", "5000000000.00")] }),
    ).toEqual([
      { path: "items.0.lineTotal", message: AMOUNT_TOO_LARGE_MESSAGE },
    ]);
  });

  it("refuses a sum that is too large, at the total", () => {
    expect(
      issuesOf(schema, {
        ...base,
        items: [line("1", "6000000000.00"), line("1", "6000000000.00")],
      }),
    ).toEqual([{ path: "total", message: AMOUNT_TOO_LARGE_MESSAGE }]);
  });

  it("reads the tax mode of the document", () => {
    const items = [line("1", MAX, "24")];
    expect(
      issuesOf(schema, { ...base, usesInclusiveTax: false, items }),
    ).not.toBeNull();
    expect(
      issuesOf(schema, { ...base, usesInclusiveTax: true, items }),
    ).toBeNull();
  });

  it("does not add an amount issue to a refused operand", () => {
    expect(
      issuesOf(schema, { ...base, items: [line("", "5000000000.00")] })?.map(
        (i) => i.message,
      ),
    ).not.toContain(AMOUNT_TOO_LARGE_MESSAGE);
  });
});
