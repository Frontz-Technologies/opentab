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

const unrated = [
  { name: "A", quantity: "1", unitPrice: "5.00", taxRate: null },
];

const intl = (ui: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    {ui}
  </NextIntlClientProvider>
);

function readReceipt(lineItems: unknown[], date: string | null = "2026-03-10") {
  uploadMock.mockResolvedValue({
    success: true,
    fileInfo,
    supplierMatch: null,
    extractedData: {
      vendorName: "Supplier SA",
      vendorVat: null,
      documentNumber: "TPY12",
      date,
      totalAmount: "5.00",
      netAmount: null,
      vatAmount: null,
      currency: "EUR",
      description: "Lunch",
      categoryId: category.id,
      lineItems,
    },
  });
}

async function chooseFile(container: HTMLElement) {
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

async function uploadReceipt(lineItems: unknown[], date?: string | null) {
  readReceipt(lineItems, date);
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
  await chooseFile(container);
  return container;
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

const editItem = {
  id: "i1",
  productId: "",
  sortOrder: 0,
  name: "Paper",
  description: "",
  quantity: "1",
  unitPrice: "10.00",
  unit: "",
  taxCategory: "",
  taxRate: "24.00",
  taxAmount: "2.40",
  lineTotal: "12.40",
};

function renderEdit(over: {
  expenseDate?: string;
  items?: unknown[];
  hasItems?: boolean;
  savedTotal?: string;
}) {
  return render(
    intl(
      <ExpenseEditForm
        expenseId="e1"
        version="v"
        savedTotal={over.savedTotal ?? "12.40"}
        savedSubtotal="10.00"
        savedTax="2.40"
        hasItems={over.hasItems ?? true}
        locked={false}
        hasAmountMismatchFlag={false}
        initial={{
          contactId: "",
          contactName: "",
          contactVatNumber: "",
          categoryId: category.id,
          expenseDate: over.expenseDate ?? "2026-03-10",
          paymentDate: "",
          currencyCode: "EUR",
          usesInclusiveTax: false,
          supplierInvoiceNumber: "",
          description: "",
          notes: "",
          items: (over.items ?? [editItem]) as never,
        }}
        contacts={[]}
        groups={[]}
        categories={[category] as never}
        defaultCurrency="EUR"
        defaultTaxRate="24"
      />,
    ),
  );
}

const save = async () =>
  act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Save" })),
  );
const dateButton = () =>
  screen.getByRole("button", { name: en.expenses.expenseDate });

describe("new expense: Clear all", () => {
  it("clears the errors with the lines", async () => {
    const container = await uploadReceipt(unrated);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save" })),
    );
    expect(screen.getByLabelText("Tax %").getAttribute("aria-invalid")).toBe(
      "true",
    );

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Clear all" })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Discard" })),
    );
    await chooseFile(container);

    expect(
      screen.getByLabelText("Tax %").getAttribute("aria-invalid"),
    ).toBeNull();
  });
});

describe("edit expense: a refused field is named where it is", () => {
  it("names the quantity and the rate and focuses the first", async () => {
    renderEdit({ items: [{ ...editItem, quantity: "", taxRate: "" }] });
    await save();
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

  it("names a blank date alone, and focuses it", async () => {
    renderEdit({ expenseDate: "" });
    await save();
    expect(updateMock).not.toHaveBeenCalled();
    expect(dateButton().getAttribute("aria-invalid")).toBe("true");
    const message = document.getElementById(
      dateButton().getAttribute("aria-describedby") as string,
    );
    expect(message?.textContent).toBe(en.expenses.dateRequired);
    expect(document.activeElement).toBe(dateButton());
  });

  it("focuses the date before a wrong line", async () => {
    renderEdit({ expenseDate: "", items: [{ ...editItem, unitPrice: "" }] });
    await save();
    expect(
      screen.getByLabelText("Unit price").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(document.activeElement).toBe(dateButton());
  });
});

describe("edit expense: saved amounts are kept", () => {
  it("saves a supplier credit note (negative saved amounts) with no lines", async () => {
    updateMock.mockResolvedValue({ success: true });
    renderEdit({
      hasItems: false,
      savedTotal: "-12.40",
      items: [{ ...editItem, unitPrice: "-10.00", taxRate: "" }],
    });
    await save();
    expect(updateMock).toHaveBeenCalledTimes(1);
    const sent = updateMock.mock.calls[0][1] as FormData;
    expect(JSON.parse(sent.get("items") as string)).toEqual([]);
  });
});

describe("new expense: a blank date is named at the date", () => {
  const ok = [{ name: "A", quantity: "1", unitPrice: "5.00", taxRate: "24" }];
  const dateButton = () =>
    screen.getByRole("button", { name: en.expenses.expenseDate });

  /** Opens the calendar and clicks the chosen day again, which clears it. */
  async function clearDate() {
    await act(async () => fireEvent.click(dateButton()));
    const chosen = document.querySelector(
      'td[data-selected="true"] button, button[data-selected-single="true"]',
    ) as HTMLElement;
    await act(async () => fireEvent.click(chosen));
  }

  it("names it alone: marked, worded, focused, nothing sent", async () => {
    await uploadReceipt(ok, null);
    await clearDate();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save" })),
    );
    expect(createMock).not.toHaveBeenCalled();
    expect(dateButton().getAttribute("aria-invalid")).toBe("true");
    const message = document.getElementById(
      dateButton().getAttribute("aria-describedby") as string,
    );
    expect(message?.textContent).toBe(en.expenses.dateRequired);
    expect(document.activeElement).toBe(dateButton());
  });

  it("focuses the date before a wrong line", async () => {
    await uploadReceipt([{ ...ok[0], taxRate: null }], null);
    await clearDate();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save" })),
    );
    expect(screen.getByLabelText("Tax %").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(dateButton());
  });
});
