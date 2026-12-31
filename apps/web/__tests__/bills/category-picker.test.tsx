// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";

const h = vi.hoisted(() => ({
  bill: vi.fn(),
  credit: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/bill-actions", () => ({
  updateBill: h.bill,
  updateSupplierCredit: h.credit,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: h.error, success: h.success },
}));
// The list of choices is its own component: here it picks on one click.
vi.mock("@/components/ui/combobox", () => ({
  Combobox: (p: { onChange: (value: string) => void }) => (
    <button type="button" onClick={() => p.onChange("c1")}>
      pick
    </button>
  ),
}));

import { CategoryPicker } from "@/app/(app)/documents/category-picker";

function save(kind: "bill" | "supplier_credit") {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <CategoryPicker expenseId="e1" kind={kind} categories={[]} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByText("pick"));
  fireEvent.click(screen.getByText(en.documents.action.saveCategory));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("picking the category of an expense", () => {
  it.each([
    ["bill", "bill"],
    ["supplier_credit", "credit"],
  ] as const)("changes a %s through its own action", async (kind, action) => {
    h[action].mockResolvedValue({ ok: true, data: {} });
    save(kind);
    await waitFor(() =>
      expect(h.success).toHaveBeenCalledWith(en.documents.result.categorySaved),
    );
    expect(h[action].mock.calls).toEqual([[{ id: "e1", categoryId: "c1" }]]);
  });

  it("says why a save is refused", async () => {
    h.bill.mockResolvedValue({
      ok: false,
      error: { code: "forbidden", message: "English text" },
    });
    save("bill");
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith(en.saleErrors.noPermission),
    );
  });
});
