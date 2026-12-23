// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { uploadMock, checkMock, createMock, addMock, cleanupMock, pushMock } =
  vi.hoisted(() => ({
    uploadMock: vi.fn(),
    checkMock: vi.fn(),
    createMock: vi.fn(),
    addMock: vi.fn(),
    cleanupMock: vi.fn(),
    pushMock: vi.fn(),
  }));

vi.mock("@/app/(app)/expenses/actions", () => ({
  createExpense: createMock,
  addReceiptToExpense: addMock,
  uploadAndExtractReceipt: uploadMock,
  checkReceiptMatch: checkMock,
  cleanupTempAttachment: cleanupMock,
  lookupVat: vi.fn(),
  findContactByVat: vi.fn(),
  createSupplierContact: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
  },
}));

import { ExpenseForm } from "@/app/(app)/expenses/new/expense-form";

const category = {
  id: "11111111-1111-4111-8111-111111111111",
  groupCode: "other",
  code: "X",
  name: "Other",
};
const match = {
  kind: "same",
  intro: "You already have this document.",
  items: [
    {
      id: "e1",
      type: "expense",
      title: "TPY12 · Mar 10, 2026 · €124.00",
      lines: [],
    },
  ],
  more: 0,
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
  checkMock.mockResolvedValue({ success: true, match: null });
  uploadMock.mockResolvedValue({
    success: true,
    fileInfo,
    supplierMatch: null,
    extractedData: {
      vendorName: "Supplier SA",
      vendorVat: null,
      documentNumber: "TPY12",
      date: "2026-03-10",
      totalAmount: "124.00",
      currency: "EUR",
      description: "Lunch",
      categoryId: category.id,
      lineItems: [
        { name: "Lunch", quantity: "1", unitPrice: "100.00", taxRate: "24" },
      ],
    },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderForm() {
  return render(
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
}

async function upload(container: HTMLElement) {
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

const numberField = (c: HTMLElement) =>
  c.querySelector('input[maxlength="100"]') as HTMLInputElement;
const values = (c: HTMLElement) =>
  Array.from(c.querySelectorAll("input")).map((i) => i.value);
const save = () => screen.getByTestId("expense-save");
const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

describe("new expense form: the receipt matches a document", () => {
  beforeEach(() => {
    checkMock.mockResolvedValue({ success: true, match });
  });

  it("checks what the read gave and shows the panel before the form is filled", async () => {
    const { container } = renderForm();
    await upload(container);
    // The form as Save would send it once filled, not the raw read.
    expect(checkMock.mock.calls[0][0]).toMatchObject({
      contactId: null,
      contactName: "Supplier SA",
      supplierInvoiceNumber: "TPY12",
      expenseDate: "2026-03-10",
      currencyCode: "EUR",
      items: [expect.objectContaining({ quantity: "1" })],
    });
    expect(screen.getByTestId("expense-match-panel")).toBeTruthy();
    expect(values(container)).not.toContain("Supplier SA");
    expect(numberField(container).value).toBe("");
    expect(screen.queryByText(en.expenses.autofillPrompt)).toBeNull();
  });

  it("fills the form from the receipt when the user uses it as a new expense", async () => {
    const { container } = renderForm();
    await upload(container);
    await click("Use it as a new expense");
    expect(screen.queryByTestId("expense-match-panel")).toBeNull();
    expect(values(container)).toContain("Supplier SA");
    expect(numberField(container).value).toBe("TPY12");
  });

  it("saves it as new without a second panel, and not once an identity field changed", async () => {
    createMock.mockResolvedValue({ success: true, expense: { id: "n1" } });
    const { container } = renderForm();
    await upload(container);
    await click("Use it as a new expense");
    await act(async () => fireEvent.click(save()));
    expect((createMock.mock.calls[0][0] as FormData).get("separate")).toBe("1");

    cleanup();
    createMock.mockClear();
    const second = renderForm();
    await upload(second.container);
    await click("Use it as a new expense");
    fireEvent.change(numberField(second.container), {
      target: { value: "TPY13" },
    });
    await act(async () => fireEvent.click(save()));
    expect(
      (createMock.mock.calls[0][0] as FormData).get("separate"),
    ).toBeNull();
  });

  it("opens the expense and removes the uploaded file", async () => {
    const { container } = renderForm();
    await upload(container);
    await click("Open it");
    expect(cleanupMock).toHaveBeenCalledWith(fileInfo.filePath);
    expect(pushMock).toHaveBeenCalledWith("/expenses/e1");
  });

  it("sends the number the user typed, not the receipt's", async () => {
    const { container } = renderForm();
    fireEvent.change(numberField(container), { target: { value: "MINE-1" } });
    await upload(container);
    const sentForm = checkMock.mock.calls[0][0];
    expect(sentForm).toMatchObject({ supplierInvoiceNumber: "MINE-1" });
    // The number is the user's: the panel must not call it the receipt's.
    expect(sentForm.receiptFields).not.toContain("number");
    expect(sentForm.receiptFields).toEqual(
      expect.arrayContaining(["amount", "vat", "date"]),
    );
    // What Save recomputes from the rate, not a figure of the client.
    expect(sentForm.items[0]).not.toHaveProperty("taxAmount");
  });

  it("does not skip the check when prices were switched to include VAT while the panel was open", async () => {
    createMock.mockResolvedValue({ success: true, expense: { id: "n1" } });
    // Prices before VAT: the read leaves the switch off.
    const data = (await uploadMock()).extractedData;
    uploadMock.mockResolvedValue({
      success: true,
      fileInfo,
      supplierMatch: null,
      extractedData: {
        ...data,
        lineItems: [
          { name: "A", quantity: "1", unitPrice: "100.00", taxRate: "24" },
        ],
      },
    });
    const { container } = renderForm();
    await upload(container);
    await act(async () =>
      fireEvent.click(
        container.querySelector("#usesInclusiveTax") as HTMLElement,
      ),
    );
    await click("Use it as a new expense");
    await act(async () => fireEvent.click(save()));
    expect(
      (createMock.mock.calls[0][0] as FormData).get("separate"),
    ).toBeNull();
  });

  describe("a read with lines that have no rate", () => {
    const readUnrated = async (total: string, count = 1) => {
      const data = (await uploadMock()).extractedData;
      uploadMock.mockResolvedValue({
        success: true,
        fileInfo,
        supplierMatch: null,
        extractedData: {
          ...data,
          totalAmount: total,
          lineItems: Array.from({ length: count }, (_, i) => ({
            name: `L${i}`,
            quantity: "1",
            unitPrice: (Number(total) / count).toFixed(2),
            taxRate: null,
          })),
        },
      });
    };
    const useAsNew = async (container: HTMLElement, inclusive: boolean) => {
      // The user sets the switch first, so the read leaves it as it is.
      const toggle = container.querySelector(
        "#usesInclusiveTax",
      ) as HTMLElement;
      for (let n = inclusive ? 1 : 2; n > 0; n--) {
        await act(async () => fireEvent.click(toggle));
      }
      await upload(container);
      await click("Use it as a new expense");
    };
    const separateSent = () =>
      (createMock.mock.calls[0][0] as FormData).get("separate");

    beforeEach(() => {
      createMock.mockResolvedValue({ success: true, expense: { id: "n1" } });
    });

    it("asks once: filling the blank rate with prices including VAT keeps the choice", async () => {
      await readUnrated("8.20");
      const { container } = renderForm();
      await useAsNew(container, true);
      await click("Use 24%");
      await act(async () => fireEvent.click(save()));
      expect(separateSent()).toBe("1");
    });

    it("asks again with prices before VAT, where the rate decides the total", async () => {
      await readUnrated("8.20");
      const { container } = renderForm();
      await useAsNew(container, false);
      await click("Use 24%");
      await act(async () => fireEvent.click(save()));
      expect(separateSent()).toBeNull();
    });

    it("asks again when an amount is changed as well", async () => {
      await readUnrated("8.20");
      const { container } = renderForm();
      await useAsNew(container, true);
      await click("Use 24%");
      fireEvent.change(screen.getByLabelText("Unit price"), {
        target: { value: "9.00" },
      });
      await act(async () => fireEvent.click(save()));
      expect(separateSent()).toBeNull();
    });

    it("keeps the choice while two blank lines are filled one after the other", async () => {
      await readUnrated("24.00", 2);
      const { container } = renderForm();
      await useAsNew(container, true);
      await act(async () =>
        fireEvent.click(screen.getAllByRole("button", { name: "Use 24%" })[0]),
      );
      await act(async () =>
        fireEvent.click(screen.getAllByRole("button", { name: "Use 24%" })[0]),
      );
      await act(async () => fireEvent.click(save()));
      expect(separateSent()).toBe("1");
    });
  });

  it("does not skip the check when the form changed while the panel was open", async () => {
    createMock.mockResolvedValue({ success: true, expense: { id: "n1" } });
    const { container } = renderForm();
    await upload(container);
    fireEvent.change(numberField(container), { target: { value: "NEW-7" } });
    await click("Use it as a new expense");
    await act(async () => fireEvent.click(save()));
    expect(
      (createMock.mock.calls[0][0] as FormData).get("separate"),
    ).toBeNull();
  });

  it("sends the saved contact the upload matched, so the check judges the form as Save will", async () => {
    const first = await uploadMock();
    uploadMock.mockClear();
    uploadMock.mockResolvedValue({
      ...first,
      supplierMatch: { contactId: "c1", displayName: "Supplier SA" },
    });
    const { container } = renderForm();
    await upload(container);
    expect(checkMock.mock.calls[0][0]).toMatchObject({ contactId: "c1" });
  });

  it("opens the expense even when the temp file cannot be removed", async () => {
    cleanupMock.mockRejectedValueOnce(new Error("storage down"));
    const { container } = renderForm();
    await upload(container);
    await click("Open it");
    expect(pushMock).toHaveBeenCalledWith("/expenses/e1");
  });

  it("adds the uploaded file to the expense and opens it", async () => {
    addMock.mockResolvedValue({ success: true });
    const { container } = renderForm();
    await upload(container);
    await click("Add my file to it");
    expect(addMock.mock.calls[0][0]).toBe("e1");
    expect(JSON.parse(addMock.mock.calls[0][1])).toMatchObject({
      filePath: fileInfo.filePath,
    });
    expect(pushMock).toHaveBeenCalledWith("/expenses/e1");
  });

  it("shows why the file was refused inside the panel, next to the button", async () => {
    addMock.mockResolvedValue({
      success: false,
      error: { attachment: ["tooMany"] },
    });
    const { container } = renderForm();
    await upload(container);
    await click("Add my file to it");
    const panel = screen.getByTestId("expense-match-panel");
    expect(within(panel).getByText(en.expenses.fileError.tooMany)).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("drops the panel when the file is removed", async () => {
    const { container } = renderForm();
    await upload(container);
    await click("Remove");
    expect(screen.queryByTestId("expense-match-panel")).toBeNull();
    expect(cleanupMock).toHaveBeenCalledWith(fileInfo.filePath);
  });
});

describe("new expense form: the receipt matches nothing", () => {
  it("fills the form and the number as before", async () => {
    const { container } = renderForm();
    await upload(container);
    expect(screen.queryByTestId("expense-match-panel")).toBeNull();
    expect(values(container)).toContain("Supplier SA");
    expect(numberField(container).value).toBe("TPY12");
  });

  it("never overwrites a number the user typed", async () => {
    const { container } = renderForm();
    fireEvent.change(numberField(container), { target: { value: "MINE-1" } });
    await upload(container);
    expect(numberField(container).value).toBe("MINE-1");
    expect(values(container)).toContain("Supplier SA");
  });

  it("fills the form when the check cannot be made", async () => {
    checkMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { container } = renderForm();
    await upload(container);
    expect(screen.queryByTestId("expense-match-panel")).toBeNull();
    expect(values(container)).toContain("Supplier SA");
  });

  it("does not check a receipt that gave nothing", async () => {
    uploadMock.mockResolvedValue({
      success: true,
      fileInfo,
      supplierMatch: null,
      extractedData: null,
    });
    const { container } = renderForm();
    await upload(container);
    expect(checkMock).not.toHaveBeenCalled();
  });
});

describe("new expense form: the receipt decides the price basis", () => {
  const twoRates = {
    vendorName: "Supplier SA",
    vendorVat: null,
    documentNumber: null,
    date: null,
    totalAmount: "8.20",
    netAmount: null,
    vatAmount: null,
    currency: "EUR",
    description: null,
    categoryId: null,
    lineItems: [
      { name: "A", quantity: "1", unitPrice: "5.00", taxRate: "24" },
      { name: "B", quantity: "1", unitPrice: "3.20", taxRate: "13" },
    ],
  };
  const withData = (extractedData: unknown) =>
    uploadMock.mockResolvedValue({
      success: true,
      fileInfo,
      supplierMatch: null,
      extractedData,
    });
  const basisBox = () =>
    screen.getByRole("checkbox", { name: en.expenses.inclusiveTax });

  it("turns the switch on and checks the match with it", async () => {
    withData(twoRates);
    const { container } = renderForm();
    await upload(container);
    expect(basisBox().getAttribute("aria-checked")).toBe("true");
    expect(checkMock.mock.calls[0][0].usesInclusiveTax).toBe(true);
  });

  it("keeps a switch the user set before the read arrived", async () => {
    // 9.82 is the prices plus VAT: the read would turn the switch off.
    withData({ ...twoRates, totalAmount: "9.82" });
    const { container } = renderForm();
    await act(async () => fireEvent.click(basisBox()));
    await upload(container);
    expect(basisBox().getAttribute("aria-checked")).toBe("true");
    expect(checkMock.mock.calls[0][0].usesInclusiveTax).toBe(true);
  });

  it("puts the switch back on Ignore", async () => {
    localStorage.removeItem("receiptAutofillPreference");
    withData(twoRates);
    const { container } = renderForm();
    await upload(container);
    expect(basisBox().getAttribute("aria-checked")).toBe("true");
    await click(en.expenses.autofillIgnore);
    expect(basisBox().getAttribute("aria-checked")).toBe("false");
  });
  it("keeps a switch the user flipped by hand on Ignore", async () => {
    localStorage.removeItem("receiptAutofillPreference");
    withData(twoRates);
    const { container } = renderForm();
    await upload(container);
    // Off and on again: the same value the read set, but now the user's.
    await act(async () => fireEvent.click(basisBox()));
    await act(async () => fireEvent.click(basisBox()));
    await click(en.expenses.autofillIgnore);
    expect(basisBox().getAttribute("aria-checked")).toBe("true");
  });

  it("keeps a switch the user flipped by hand when the file is removed", async () => {
    withData(twoRates);
    const { container } = renderForm();
    await upload(container);
    await act(async () => fireEvent.click(basisBox()));
    await act(async () => fireEvent.click(basisBox()));
    await click("Remove");
    expect(basisBox().getAttribute("aria-checked")).toBe("true");
  });
});
