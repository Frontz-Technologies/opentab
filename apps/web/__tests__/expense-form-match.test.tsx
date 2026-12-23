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

const { uploadMock, createMock, addMock, pushMock } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  createMock: vi.fn(),
  addMock: vi.fn(),
  pushMock: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/actions", () => ({
  createExpense: createMock,
  addReceiptToExpense: addMock,
  uploadAndExtractReceipt: uploadMock,
  checkReceiptMatch: vi.fn().mockResolvedValue({ success: true, match: null }),
  cleanupTempAttachment: vi.fn(),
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

beforeEach(() => {
  localStorage.setItem("receiptAutofillPreference", "always");
  uploadMock.mockResolvedValue({
    success: true,
    fileInfo: {
      tempId: "t",
      filePath: "org/tmp/t.pdf",
      fileName: "r.pdf",
      mimeType: "application/pdf",
      fileSize: 10,
      fileHash: "h",
    },
    supplierMatch: null,
    extractedData: {
      vendorName: "Supplier SA",
      vendorVat: null,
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

async function filledForm() {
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

const save = () => screen.getByTestId("expense-save");
const sent = (call = 0) => createMock.mock.calls[call][0] as FormData;

describe("new expense form: match panel", () => {
  it("sends one attempt id per form, and no separate flag at first", async () => {
    createMock.mockResolvedValue({
      success: false,
      error: { _: ["alreadyRecorded"] },
      match,
    });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    await act(async () => fireEvent.click(save()));
    expect(sent(0).get("attemptId")).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent(1).get("attemptId")).toBe(sent(0).get("attemptId"));
    expect(sent(0).get("separate")).toBeNull();
  });

  it("shows the panel and saves apart with the same attempt id", async () => {
    createMock.mockResolvedValueOnce({
      success: false,
      error: { _: ["alreadyRecorded"] },
      match,
    });
    createMock.mockResolvedValueOnce({ success: true, expense: { id: "new" } });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    expect(screen.getByTestId("expense-match-panel")).toBeTruthy();
    expect(screen.queryByText(/alreadyRecorded/)).toBeNull();
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Save as separate expense" }),
      ),
    );
    expect(sent(1).get("separate")).toBe("1");
    expect(sent(1).get("attemptId")).toBe(sent(0).get("attemptId"));
    expect(pushMock).toHaveBeenCalledWith("/expenses");
  });

  it("opens the expense the panel names, and the inbox for a waiting record", async () => {
    createMock.mockResolvedValue({
      success: false,
      error: { _: ["alreadyRecorded"] },
      match: {
        ...match,
        items: [
          ...match.items,
          { id: "r1", type: "source", title: "R", lines: [] },
        ],
      },
    });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    const open = screen.getAllByRole("button", { name: "Open it" });
    fireEvent.click(open[0]);
    expect(pushMock).toHaveBeenLastCalledWith("/expenses/e1");
    fireEvent.click(open[1]);
    expect(pushMock).toHaveBeenLastCalledWith("/inbox");
  });

  it("clears the panel when the invoice number is edited", async () => {
    createMock.mockResolvedValue({
      success: false,
      error: { _: ["alreadyRecorded"] },
      match,
    });
    const container = await filledForm();
    await act(async () => fireEvent.click(save()));
    expect(screen.getByTestId("expense-match-panel")).toBeTruthy();
    const number = container.querySelector(
      'input[maxlength="100"]',
    ) as HTMLInputElement;
    fireEvent.change(number, { target: { value: "NEW-1" } });
    expect(screen.queryByTestId("expense-match-panel")).toBeNull();
  });

  it("says so and opens the expense when the attempt was saved already", async () => {
    createMock.mockResolvedValue({
      success: true,
      replayed: true,
      expense: { id: "e9" },
    });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    expect(pushMock).toHaveBeenCalledWith("/expenses/e9");
  });

  it("tells the user when the system is busy", async () => {
    createMock.mockResolvedValue({ success: false, error: { _: ["busy"] } });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    expect(
      screen.getByText("The system is busy. Try again in a moment."),
    ).toBeTruthy();
  });

  it("keeps the form and the attempt id when the call fails, and Save again gets the replay", async () => {
    createMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    createMock.mockResolvedValueOnce({
      success: true,
      replayed: true,
      expense: { id: "e7" },
    });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    expect(
      screen.getByText(
        "Could not reach the server. Your entry is kept, press Save again.",
      ),
    ).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(save()));
    expect(sent(1).get("attemptId")).toBe(sent(0).get("attemptId"));
    expect(sent(1).get("items")).toBe(sent(0).get("items"));
    expect(pushMock).toHaveBeenCalledWith("/expenses/e7");
  });

  it("moves focus to the panel when it appears", async () => {
    createMock.mockResolvedValue({
      success: false,
      error: { _: ["alreadyRecorded"] },
      match,
    });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    expect(document.activeElement).toBe(
      screen.getByTestId("expense-match-panel"),
    );
  });

  it("uses a new attempt id when the entry changed after a lost answer", async () => {
    createMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    createMock.mockResolvedValueOnce({ success: true, expense: { id: "e8" } });
    const container = await filledForm();
    await act(async () => fireEvent.click(save()));
    const number = container.querySelector(
      'input[maxlength="100"]',
    ) as HTMLInputElement;
    fireEvent.change(number, { target: { value: "CHANGED-1" } });
    await act(async () => fireEvent.click(save()));
    expect(sent(1).get("attemptId")).not.toBe(sent(0).get("attemptId"));
  });

  it("uses a new attempt id when another file was attached after a lost answer", async () => {
    createMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    createMock.mockResolvedValueOnce({ success: true, expense: { id: "e9" } });
    // One fixed id everywhere, so the line item is the same each time the
    // file is read and only the attachment differs; a call is a new attempt id.
    const uuid = vi
      .spyOn(crypto, "randomUUID")
      .mockReturnValue("11111111-1111-4111-8111-111111111111");
    const container = await filledForm();
    await act(async () => fireEvent.click(save()));
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Remove" })),
    );
    const first = (await uploadMock.mock.results[0].value).fileInfo;
    uploadMock.mockResolvedValueOnce({
      ...(await uploadMock.mock.results[0].value),
      fileInfo: { ...first, filePath: "org/tmp/t2.pdf", fileHash: "h2" },
    });
    const input = container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await act(async () =>
      fireEvent.change(input, {
        target: {
          files: [new File(["y"], "r2.pdf", { type: "application/pdf" })],
        },
      }),
    );
    const before = uuid.mock.calls.length;
    await act(async () => fireEvent.click(save()));
    expect(JSON.parse(sent(1).get("attachment") as string).fileHash).toBe("h2");
    expect(uuid.mock.calls.length).toBe(before + 1);
    uuid.mockRestore();
  });

  it("keeps the form when the answer is not a server error (a gateway page)", async () => {
    createMock.mockRejectedValueOnce(
      new Error("An unexpected response was received from the server."),
    );
    await filledForm();
    await act(async () => fireEvent.click(save()));
    expect(
      screen.getByText(
        "Could not reach the server. Your entry is kept, press Save again.",
      ),
    ).toBeTruthy();
  });

  it("does not hide an error the server reported behind the connection message", async () => {
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("boom"), { digest: "123" }),
    );
    await filledForm();
    await expect(act(async () => fireEvent.click(save()))).rejects.toThrow(
      "boom",
    );
  });
});

describe("new expense form: Add my file to it", () => {
  const same = {
    success: false,
    error: { _: ["alreadyRecorded"] },
    match,
  };

  it("adds the uploaded file to the expense found and opens it", async () => {
    createMock.mockResolvedValue(same);
    addMock.mockResolvedValue({ success: true });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Add my file to it" }),
      ),
    );
    expect(addMock).toHaveBeenCalledTimes(1);
    expect(addMock.mock.calls[0][0]).toBe("e1");
    expect(JSON.parse(addMock.mock.calls[0][1])).toMatchObject({
      filePath: "org/tmp/t.pdf",
      fileName: "r.pdf",
    });
    expect(pushMock).toHaveBeenCalledWith("/expenses/e1");
  });

  it("keeps the panel and the file when the answer is lost, and a second click opens the expense", async () => {
    createMock.mockResolvedValue(same);
    addMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    addMock.mockResolvedValueOnce({ success: true, already: true });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Add my file to it" }),
      ),
    );
    expect(
      screen.getByText(
        "Could not reach the server. Press Add my file to it again.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("expense-match-panel")).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Add my file to it" }),
      ),
    );
    expect(addMock).toHaveBeenCalledTimes(2);
    expect(addMock.mock.calls[1]).toEqual(addMock.mock.calls[0]);
    expect(pushMock).toHaveBeenCalledWith("/expenses/e1");
  });

  it("does not hide an error the server reported behind the connection message", async () => {
    createMock.mockResolvedValue(same);
    addMock.mockRejectedValueOnce(
      Object.assign(new Error("boom"), { digest: "123" }),
    );
    await filledForm();
    await act(async () => fireEvent.click(save()));
    await expect(
      act(async () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Add my file to it" }),
        ),
      ),
    ).rejects.toThrow("boom");
  });

  it("shows why a file was refused and keeps the panel", async () => {
    createMock.mockResolvedValue(same);
    addMock.mockResolvedValue({
      success: false,
      error: { attachment: ["usedElsewhere"] },
    });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Add my file to it" }),
      ),
    );
    // Next to the button, not only in the bar at the top of the form.
    expect(
      within(screen.getByTestId("expense-match-panel")).getByText(
        "This file is already attached to another expense or document.",
      ),
    ).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("shows the reason when a storage error stops the file", async () => {
    createMock.mockResolvedValue(same);
    addMock.mockResolvedValue({
      success: false,
      error: { attachment: ["failed"] },
    });
    await filledForm();
    await act(async () => fireEvent.click(save()));
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Add my file to it" }),
      ),
    );
    expect(
      screen.getByText("Could not change the file. Try again."),
    ).toBeTruthy();
  });

  it("offers no button once the file is removed", async () => {
    createMock.mockResolvedValue(same);
    await filledForm();
    await act(async () => fireEvent.click(save()));
    expect(
      screen.getByRole("button", { name: "Add my file to it" }),
    ).toBeTruthy();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Remove" })),
    );
    expect(
      screen.queryByRole("button", { name: "Add my file to it" }),
    ).toBeNull();
  });
});
