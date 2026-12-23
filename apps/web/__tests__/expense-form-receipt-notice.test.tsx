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

const { uploadMock, createMock } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  createMock: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/actions", () => ({
  createExpense: createMock,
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
const twoRates = [
  { name: "A", quantity: "1", unitPrice: "5.00", taxRate: "24" },
  { name: "B", quantity: "1", unitPrice: "3.20", taxRate: "13" },
];

function read(over: Record<string, unknown>) {
  uploadMock.mockResolvedValue({
    success: true,
    fileInfo,
    supplierMatch: null,
    extractedData: {
      vendorName: "Supplier SA",
      vendorVat: null,
      documentNumber: "TPY12",
      date: "2026-03-10",
      totalAmount: "8.20",
      netAmount: null,
      vatAmount: null,
      currency: "EUR",
      description: "Lunch",
      categoryId: category.id,
      lineItems: twoRates,
      ...over,
    },
  });
}

beforeEach(() => {
  localStorage.setItem("receiptAutofillPreference", "always");
  read({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function renderAndUpload() {
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ExpenseForm
        contacts={[]}
        groups={[]}
        categories={[category] as never}
        defaultCurrency="EUR"
        defaultTaxRate="24"
        aiExtractionAvailable
      />
    </NextIntlClientProvider>,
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
  return container;
}

const notice = () => screen.queryByTestId("receipt-notice");
const rates = () =>
  screen.getAllByLabelText("Tax %").map((i) => (i as HTMLInputElement).value);
const isOn = () =>
  screen.getByRole("checkbox").getAttribute("aria-checked") === "true";
const switchOf = () => screen.getByRole("checkbox");

describe("new expense: notice when the form is not the printed total", () => {
  it("says nothing when the lines add up to the printed total", async () => {
    await renderAndUpload();
    expect(notice()).toBeNull();
  });

  it("shows both amounts after the user turns the switch off, and keeps the choice", async () => {
    await renderAndUpload();
    expect(isOn()).toBe(true);
    await act(async () => fireEvent.click(switchOf()));
    expect(isOn()).toBe(false);
    expect(notice()?.textContent).toContain("9,82");
    expect(notice()?.textContent).toContain("8,20");
    // Back on: the amounts agree and the message goes.
    await act(async () => fireEvent.click(switchOf()));
    expect(notice()).toBeNull();
  });

  it("shows the notice when no basis fits the printed total", async () => {
    read({ totalAmount: "9.00" });
    await renderAndUpload();
    expect(notice()?.textContent).toContain("9,00");
  });

  it("says a printed total was not taken over", async () => {
    read({ totalAmount: "1,234.50" });
    await renderAndUpload();
    expect(notice()?.textContent).toContain("1,234.50");
    expect(notice()?.textContent).toContain("could not be taken over");
  });

  it("goes away with Ignore", async () => {
    localStorage.removeItem("receiptAutofillPreference");
    read({ totalAmount: "9.00" });
    await renderAndUpload();
    expect(notice()).not.toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Ignore" })),
    );
    expect(notice()).toBeNull();
  });

  it("goes away with the file", async () => {
    read({ totalAmount: "9.00" });
    await renderAndUpload();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Remove" })),
    );
    expect(notice()).toBeNull();
  });

  it("does not block saving", async () => {
    createMock.mockResolvedValue({ success: true, expense: { id: "n1" } });
    read({ totalAmount: "9.00" });
    await renderAndUpload();
    await act(async () => fireEvent.click(screen.getByTestId("expense-save")));
    expect(createMock).toHaveBeenCalledTimes(1);
  });
});

describe("new expense: a line whose VAT rate was not read", () => {
  beforeEach(() => {
    read({
      totalAmount: "12.00",
      lineItems: [
        { name: "A", quantity: "1", unitPrice: "12.00", taxRate: null },
      ],
    });
  });

  it("keeps the rate empty and says so", async () => {
    await renderAndUpload();
    expect(rates()).toEqual([""]);
    expect(screen.getByText("VAT rate not on the document")).toBeTruthy();
    expect(notice()).toBeNull();
  });

  it("does not save until the line has a rate", async () => {
    await renderAndUpload();
    await act(async () => fireEvent.click(screen.getByTestId("expense-save")));
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      "Choose a VAT rate for every line",
    );
  });

  it("fills the usual rate with one click and keeps the price", async () => {
    await renderAndUpload();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Use 24%" })),
    );
    expect(rates()).toEqual(["24"]);
    expect(screen.queryByText("VAT rate not on the document")).toBeNull();
    expect(notice()).toBeNull();
  });

  it("takes No VAT as 0%, which is a choice", async () => {
    await renderAndUpload();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "No VAT" })),
    );
    expect(rates()).toEqual(["0"]);
    expect(screen.queryByText("VAT rate not on the document")).toBeNull();
  });
});
