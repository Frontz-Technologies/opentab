// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { uploadMock, createMock, updateMock } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  createMock: vi.fn(),
  updateMock: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/actions", () => ({
  createExpense: createMock,
  updateExpense: updateMock,
  addReceiptToExpense: vi.fn(),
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
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

import { ExpenseForm } from "@/app/(app)/expenses/new/expense-form";
import { ExpenseEditForm } from "@/app/(app)/expenses/[id]/edit/expense-edit-form";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
(
  Element.prototype as unknown as { scrollIntoView: () => void }
).scrollIntoView = () => {};

const category = {
  id: "11111111-1111-4111-8111-111111111111",
  groupCode: "other",
  code: "X",
  name: "Other",
};
const fileInfo = {
  tempId: "t",
  filePath: "org/tmp/t.pdf",
  fileName: "r.pdf",
  mimeType: "application/pdf",
  fileSize: 10,
  fileHash: "h",
};

beforeEach(() => {
  localStorage.setItem("receiptAutofillPreference", "always");
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const intl = (ui: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    {ui}
  </NextIntlClientProvider>
);

async function uploadReceipt(lineItems: unknown[]) {
  uploadMock.mockResolvedValue({
    success: true,
    fileInfo,
    supplierMatch: null,
    extractedData: {
      vendorName: "Supplier SA",
      vendorVat: null,
      documentNumber: "TPY12",
      date: "2026-03-10",
      totalAmount: "5.00",
      netAmount: null,
      vatAmount: null,
      currency: "EUR",
      description: "Lunch",
      categoryId: category.id,
      lineItems,
    },
  });
  const { container } = render(
    intl(
      <ExpenseForm
        contacts={[]}
        groups={[]}
        categories={[category] as never}
        defaultCurrency="EUR"
        defaultTaxRate="24"
        aiExtractionAvailable
      />,
    ),
  );
  const input = container.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  await act(async () =>
    fireEvent.change(input, {
      target: {
        files: [new File(["x"], "r.pdf", { type: "application/pdf" })],
      },
    }),
  );
}

describe("new expense: a refused line is named at the line", () => {
  it("waits with the message at the rate, and puts the focus there", async () => {
    await uploadReceipt([
      { name: "A", quantity: "1", unitPrice: "5.00", taxRate: null },
    ]);
    const rate = screen.getByLabelText("Tax %");
    expect(rate.getAttribute("aria-invalid")).toBeNull();

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save" })),
    );

    expect(createMock).not.toHaveBeenCalled();
    expect(rate.getAttribute("aria-invalid")).toBe("true");
    const message = document.getElementById(
      rate.getAttribute("aria-describedby") as string,
    );
    expect(message?.textContent).toBe(en.lineItems.taxRate);
    expect(document.activeElement).toBe(rate);
    // The other fields of the line are fine.
    expect(
      screen.getByLabelText("Unit price").getAttribute("aria-invalid"),
    ).toBeNull();
  });
});

describe("edit expense: a refused line is named at the line", () => {
  const item = {
    id: "i1",
    productId: "",
    sortOrder: 0,
    name: "Paper",
    description: "",
    quantity: "",
    unitPrice: "10.00",
    unit: "",
    taxCategory: "",
    taxRate: "",
    taxAmount: "0.00",
    lineTotal: "0.00",
  };
  it("names the quantity and the rate and focuses the first", async () => {
    render(
      intl(
        <ExpenseEditForm
          expenseId="e1"
          version="v"
          savedTotal="12.40"
          savedSubtotal="10.00"
          savedTax="2.40"
          hasItems
          locked={false}
          hasAmountMismatchFlag={false}
          initial={{
            contactId: "",
            contactName: "",
            contactVatNumber: "",
            categoryId: category.id,
            expenseDate: "2026-03-10",
            paymentDate: "",
            currencyCode: "EUR",
            usesInclusiveTax: false,
            supplierInvoiceNumber: "",
            description: "",
            notes: "",
            items: [item],
          }}
          contacts={[]}
          groups={[]}
          categories={[category] as never}
          defaultCurrency="EUR"
          defaultTaxRate="24"
        />,
      ),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save" })),
    );
    expect(updateMock).not.toHaveBeenCalled();
    const qty = screen.getByLabelText("Qty");
    expect(qty.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("Tax %").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(screen.getByText(en.lineItems.quantity)).toBeTruthy();
    expect(document.activeElement).toBe(qty);
    expect(
      screen.getAllByText(en.lineItems.fixHighlighted).length,
    ).toBeGreaterThan(0);
  });
});
