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
