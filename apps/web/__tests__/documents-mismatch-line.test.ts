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
  const noExpense = {
    expenseId: null,
    invoiceId: null,
    flagKind: "amount_mismatch",
    needsPerson: false,
    currency: null,
    documentCurrency: null,
    reason: "vat_line",
  } as Parameters<typeof mismatchLine>[1];
  const saleRow = {
    ...noExpense,
    invoiceId: "inv1",
    flagKind: "number_conflict",
    reason: "number_conflict",
  } as Parameters<typeof mismatchLine>[1];

  it("shows the VAT difference on a fresh-draft mismatch with no expense", () => {
    expect(
      mismatchLine(
        t,
        noExpense,
        detail({
          documentVat: "24.00",
          canonicalVat: "0.00",
          vatDiffers: true,
        }),
        undefined,
      ),
    ).toBe("todo.vatLine 0.00|24.00");
  });

  it("shows the source and target VAT on a sale number conflict", () => {
    expect(
      mismatchLine(
        t,
        { ...saleRow, reason: "vat_line" } as Parameters<
          typeof mismatchLine
        >[1],
        detail({
          documentVat: "24.00",
          canonicalVat: "0.00",
          vatDiffers: true,
        }),
        undefined,
      ),
    ).toBe("todo.vatLine 0.00|24.00");
  });

  it("says nothing more on a number conflict whose VAT agrees", () => {
    expect(mismatchLine(t, saleRow, detail({}), undefined)).toBe("");
  });

  it("says the neutral source amount when no VAT is stored", () => {
    expect(
      mismatchLine(
        t,
        { ...noExpense, reason: "source_amount" } as Parameters<
          typeof mismatchLine
        >[1],
        detail({}),
        undefined,
      ),
    ).toBe("todo.sourceAmount 100.00");
  });

  it("keeps the reverse-charge copy for a record a person must decide", () => {
    expect(
      mismatchLine(
        t,
        {
          ...row,
          needsPerson: true,
          reason: "reverse_charge_vat",
        } as Parameters<typeof mismatchLine>[1],
        detail({}),
        undefined,
      ),
    ).toBe("todo.reverseChargeVat");
  });

  it("says no expense was made for a reverse charge without one", () => {
    expect(
      mismatchLine(
        t,
        {
          ...noExpense,
          needsPerson: true,
          reason: "no_expense_reverse_charge",
        } as Parameters<typeof mismatchLine>[1],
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
