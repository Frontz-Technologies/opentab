import { describe, it, expect, vi } from "vitest";

vi.mock("@/app/(app)/documents/exception-actions", () => ({
  ExceptionActions: () => null,
}));
vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(),
  getTranslations: vi.fn(),
}));

const { mismatchLine } = await import("@/app/(app)/documents/todo-list");

const t = ((key: string, vars?: Record<string, string>) =>
  vars ? `${key} ${Object.values(vars).join("|")}` : key) as Parameters<
  typeof mismatchLine
>[0];
const row = {
  expenseId: "e1",
  needsPerson: false,
  currency: null,
  reason: "amounts",
} as Parameters<typeof mismatchLine>[1];
const detail = (over: Record<string, string | boolean | null>) => ({
  canonicalAmount: "100.00",
  documentAmount: "100.00",
  canonicalVat: null,
  documentVat: null,
  vatDiffers: false,
  ...over,
});

describe("mismatchLine shows a VAT difference", () => {
  it("adds a VAT line when only the VAT differs", () => {
    expect(
      mismatchLine(
        t,
        row,
        detail({
          canonicalVat: "19.35",
          documentVat: "0.00",
          vatDiffers: true,
        }),
        undefined,
      ),
    ).toBe(
      "todo.yourAmount 100.00 · todo.sourceAmount 100.00 · todo.vatLine 19.35|0.00",
    );
  });

  it("adds nothing when the VAT agrees or is not stored", () => {
    const plain = "todo.yourAmount 100.00 · todo.sourceAmount 100.00";
    expect(
      mismatchLine(
        t,
        row,
        detail({ canonicalVat: "24.00", documentVat: "24.00" }),
        undefined,
      ),
    ).toBe(plain);
    expect(mismatchLine(t, row, detail({}), undefined)).toBe(plain);
  });
});

describe("mismatchLine says the real reason for a flag with no expense", () => {
  const withReason = (reason: string, over: object = {}) =>
    ({
      expenseId: null,
      invoiceId: null,
      needsPerson: false,
      currency: null,
      documentCurrency: null,
      reason,
      ...over,
    }) as unknown as Parameters<typeof mismatchLine>[1];

  it('never says "yours" for a draft nobody booked: the stated source VAT', () => {
    expect(
      mismatchLine(
        t,
        withReason("no_expense_vat", { documentCurrency: "EUR" }),
        detail({
          documentVat: "24.00",
          canonicalVat: "0.00",
          vatDiffers: true,
        }),
        undefined,
      ),
    ).toBe("todo.noExpenseVat €24,00");
  });

  it("says the stated source amount when no VAT is stored", () => {
    expect(
      mismatchLine(t, withReason("no_expense_amount"), detail({}), undefined),
    ).toBe("todo.noExpenseAmount 100.00");
  });

  it("says nothing when the source states no amount", () => {
    expect(
      mismatchLine(
        t,
        withReason("no_expense_amount"),
        detail({ documentAmount: null }),
        undefined,
      ),
    ).toBe("");
  });

  it("keeps the reverse-charge copy for a record a person must decide", () => {
    expect(
      mismatchLine(
        t,
        withReason("reverse_charge_vat", { expenseId: "e1" }),
        detail({}),
        undefined,
      ),
    ).toBe("todo.reverseChargeVat");
  });

  it("says no expense was made for a reverse charge without one", () => {
    expect(
      mismatchLine(
        t,
        withReason("no_expense_reverse_charge", { needsPerson: true }),
        detail({}),
        undefined,
      ),
    ).toBe("todo.noExpenseReverseCharge");
  });
});

describe("mismatchLine labels each amount with its own currency", () => {
  const mixedRow = {
    expenseId: "e1",
    needsPerson: false,
    currency: "EUR",
    documentCurrency: "USD",
    reason: "amounts",
  } as Parameters<typeof mismatchLine>[1];

  it("shows the source amounts in the document currency, not the expense one", () => {
    expect(
      mismatchLine(
        t,
        mixedRow,
        detail({
          canonicalAmount: "100.00",
          documentAmount: "107.50",
          canonicalVat: "19.35",
          documentVat: "21.00",
          vatDiffers: true,
        }),
        undefined,
      ),
    ).toBe(
      "todo.yourAmount €100,00 · todo.sourceAmount $107,50 · todo.vatLine €19,35|$21,00",
    );
  });
});

describe("mismatchLine for an issued record with no owner", () => {
  it("prints no amount line", () => {
    expect(
      mismatchLine(
        t,
        { ...row, expenseId: null, reason: "no_amount" } as typeof row,
        detail({ canonicalAmount: null, documentAmount: "50.00" }),
        undefined,
      ),
    ).toBe("");
  });
});
