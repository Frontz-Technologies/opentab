import { describe, it, expect, vi } from "vitest";

vi.mock("@/app/(app)/documents/exception-actions", () => ({
  ExceptionActions: () => null,
}));
vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(),
  getTranslations: vi.fn(),
}));

const { mismatchLine, showsMismatchLine } =
  await import("@/app/(app)/documents/todo-list");

const t = ((key: string, vars?: Record<string, string>) =>
  vars ? `${key} ${Object.values(vars).join("|")}` : key) as Parameters<
  typeof mismatchLine
>[0];
const row = {
  documentId: "e1",
  documentKind: "bill",
  reviewReason: null,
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

describe("mismatchLine of a bill whose withheld tax changed", () => {
  it("leaves the amounts to the owed and withheld differences", () => {
    expect(
      mismatchLine(
        t,
        row,
        {
          ...detail({ canonicalAmount: "1040.00", documentAmount: "1240.00" }),
          differences: [
            { field: "owed", ours: "1040.00", theirs: "1240.00" },
            { field: "withheld", ours: "200.00", theirs: "0.00" },
          ],
        },
        undefined,
      ),
    ).toBe("");
  });
});

describe("mismatchLine of a cancelled match", () => {
  it("says the matching document is cancelled, whatever the amounts", () => {
    const cancelled = { ...row, reason: "cancelled" } as typeof row;
    expect(mismatchLine(t, cancelled, detail({}), undefined)).toBe(
      "todo.review.cancelled",
    );
  });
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
    ).toBe("todo.vatLine 19,35|0,00");
  });

  it("adds nothing when the VAT agrees or is not stored", () => {
    const plain = "";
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
      documentId: null,
      documentKind: null,
      reviewReason: null,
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
    ).toBe("todo.noExpenseAmount 100,00");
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

  it.each([
    "supplier_vat_charged",
    "base_differs",
    "totals_differ",
    "gross_differs",
    "extra_charges",
  ])(
    "says the stored review reason %s, with or without an expense",
    (reason) => {
      for (const over of [{ documentId: "e1" }, { documentId: null }]) {
        expect(
          mismatchLine(
            t,
            withReason(reason, { ...over, reviewReason: reason }),
            detail({}),
            undefined,
          ),
        ).toBe(`todo.review.${reason}`);
      }
    },
  );
});

describe("mismatchLine labels each amount with its own currency", () => {
  const mixedRow = {
    documentId: "e1",
    documentKind: "bill",
    reviewReason: null,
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
        { ...row, documentId: null, reason: "no_amount" } as typeof row,
        detail({ canonicalAmount: null, documentAmount: "50.00" }),
        undefined,
      ),
    ).toBe("");
  });
});

describe("showsMismatchLine", () => {
  it("is true for every group that prints a mismatch line, source_review included", () => {
    for (const key of ["amount_mismatch", "source_review", "number_conflict"]) {
      expect(showsMismatchLine(key)).toBe(true);
    }
  });

  it("is false for the other groups", () => {
    for (const key of ["unmatched", "cancelled_in_source", "other"]) {
      expect(showsMismatchLine(key)).toBe(false);
    }
  });
});
