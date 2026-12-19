// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { uploadMock } = vi.hoisted(() => ({ uploadMock: vi.fn() }));

vi.mock("@/app/(app)/expenses/actions", () => ({
  createExpense: vi.fn(),
  uploadAndExtractReceipt: uploadMock,
  checkReceiptMatch: vi.fn().mockResolvedValue({ success: true, match: null }),
  cleanupTempAttachment: vi.fn(),
  lookupVat: vi.fn(),
  findContactByVat: vi.fn(),
  createSupplierContact: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { ExpenseForm } from "@/app/(app)/expenses/new/expense-form";

afterEach(cleanup);

function renderForm() {
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ExpenseForm
        contacts={[]}
        groups={[]}
        categories={[]}
        defaultCurrency="EUR"
        defaultTaxRate="24"
      />
    </NextIntlClientProvider>,
  );
  const input = container.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  const file = new File(["x"], "receipt.pdf", { type: "application/pdf" });
  return { input, file };
}

describe("new expense: Save while a file uploads", () => {
  it("disables Save with an uploading text until the upload fails", async () => {
    let finish!: (value: unknown) => void;
    uploadMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { input, file } = renderForm();
    const save = screen.getByTestId("expense-save") as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    expect(save.textContent).toBe("Save");

    fireEvent.change(input, { target: { files: [file] } });
    expect(save.disabled).toBe(true);
    expect(save.textContent).toBe("Uploading...");

    await act(async () => finish({ success: false, error: "type" }));
    expect(save.disabled).toBe(false);
    expect(save.textContent).toBe("Save");
  });

  it("enables Save again when the upload throws", async () => {
    let fail!: (reason: unknown) => void;
    uploadMock.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const { input, file } = renderForm();
    const save = screen.getByTestId("expense-save") as HTMLButtonElement;

    fireEvent.change(input, { target: { files: [file] } });
    expect(save.disabled).toBe(true);

    await act(async () => fail(new Error("network")));
    expect(save.disabled).toBe(false);
  });
});
