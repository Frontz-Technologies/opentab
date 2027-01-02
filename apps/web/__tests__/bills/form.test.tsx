// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import { NumberFormatProvider } from "../../components/providers/number-format-provider";
import {
  BillForm,
  type BillFormProps,
} from "@/app/(app)/expenses/new/bill-form";
import { emptyFields } from "@/app/(app)/expenses/new/form-values";
import { fieldsOfBill } from "@/app/(app)/expenses/new/stored-fields";
import { storedBill } from "./bill-detail-fixture";

const h = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  credit: vi.fn(),
  check: vi.fn(),
  upload: vi.fn(),
  add: vi.fn(),
  book: vi.fn(),
  link: vi.fn(),
  push: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/bill-actions", () => ({
  addDocumentFile: h.add,
  createBillFromInbox: h.book,
  linkInboxFile: h.link,
  createBill: h.create,
  updateBill: h.update,
  createSupplierCredit: h.credit,
  checkBillMatch: h.check,
}));
vi.mock("@/app/(app)/expenses/upload-actions", () => ({
  uploadReceipt: h.upload,
}));
vi.mock("@/app/(app)/expenses/bill-supplier-actions", () => ({
  findContactByTaxId: vi.fn(async () => ({
    ok: true,
    data: { contact: null },
  })),
  addSupplierContact: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({
  getSaleRate: vi.fn(async () => ({ ok: true, data: { rate: "0.92" } })),
}));
vi.mock("@/app/(app)/contacts/actions", () => ({ createContact: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: h.toastError, success: vi.fn(), warning: vi.fn() },
}));

const refused = (
  reason: string,
  ...issues: { path: string; message: string }[]
) => ({
  ok: false,
  error: {
    code: "invalid_state",
    message: "",
    issues: [{ path: "reason", message: reason }, ...issues],
  },
});

const props = (over: Partial<BillFormProps> = {}): BillFormProps => ({
  contacts: [],
  groups: [],
  categories: [],
  baseCurrency: "EUR",
  defaultTaxRate: "24",
  initial: emptyFields("EUR", "2026-12-30"),
  stored: { recorded: false, extras: {} },
  ...over,
});
const show = (over: Partial<BillFormProps> = {}) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value="us">
        <BillForm {...props(over)} />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );

const editOf = (
  bill: ReturnType<typeof storedBill>,
  over: Partial<NonNullable<BillFormProps["edit"]>> = {},
) => {
  const { fields, stored } = fieldsOfBill(bill, "EUR");
  return {
    initial: fields,
    stored,
    edit: {
      id: bill.id,
      kind: "bill" as const,
      version: bill.version,
      paidOnMode: "field" as const,
      locked: false,
      ...over,
    },
  };
};

const click = (name: string | RegExp) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
const save = () =>
  act(async () => fireEvent.click(screen.getByTestId("expense-save")));
const type = (el: Element, value: string) =>
  act(async () => fireEvent.change(el, { target: { value } }));
const supplier = () => screen.getByPlaceholderText("Select or type a supplier");
const byId = (suffix: string) =>
  document.querySelector(`[id$="-${suffix}"]`) as HTMLInputElement;

async function addLine(name: string, price: string) {
  await click(en.invoices.addItem);
  await type(screen.getByPlaceholderText(en.invoices.itemName), name);
  await type(screen.getByRole("textbox", { name: "Unit price" }), price);
}

async function upload() {
  const input = document.querySelector(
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

const read = (over: object = {}) => ({
  ok: true,
  data: {
    fileId: "33333333-3333-4333-8333-333333333333",
    fileName: "r.pdf",
    fileSize: 2048,
    supplierMatch: null,
    extractedData: null,
    ...over,
  },
});
const unread = {
  vendorName: "Supplier SA",
  vendorVat: null,
  documentNumber: null,
  date: null,
  totalAmount: null,
  netAmount: null,
  vatAmount: null,
  currency: null,
  description: null,
  categoryId: null,
  lineItems: [],
};

beforeEach(() => {
  localStorage.setItem("receiptAutofillPreference", "always");
  h.create.mockResolvedValue({ ok: true, data: { id: "new-id" } });
  h.update.mockResolvedValue({ ok: true, data: { id: "e1" } });
  h.check.mockResolvedValue({ ok: true, data: { match: null } });
  h.add.mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a new expense", () => {
  it("refuses an unpaid one without a supplier at that field (B5)", async () => {
    show();
    await addLine("Rent", "100");
    await save();
    expect(h.create).not.toHaveBeenCalled();
    expect(screen.getByText(en.expenses.supplierRequired)).toBeTruthy();
  });

  it("saves a typed one and opens it, never filling Paid on (B1)", async () => {
    show();
    await type(supplier(), "Acme");
    await addLine("Rent", "100");
    await save();
    expect(h.create.mock.calls[0][0]).toMatchObject({
      counterpartyName: "Acme",
      lines: [{ name: "Rent", unitPrice: "100", taxes: [{ rate: "24" }] }],
    });
    expect(h.create.mock.calls[0][0]).not.toHaveProperty("paidOn");
    expect(h.push).toHaveBeenCalledWith("/expenses/new-id");
  });

  it("sends the same attempt after a lost answer and keeps what was typed (B23)", async () => {
    h.create.mockRejectedValueOnce(new Error("gone"));
    show();
    await type(supplier(), "Acme");
    await addLine("Rent", "100");
    await save();
    expect(screen.getByText(en.saleForm.lostAnswerExpense)).toBeTruthy();
    expect((supplier() as HTMLInputElement).value).toBe("Acme");
    await save();
    const [first, second] = h.create.mock.calls.map((c) => c[0].attemptId);
    expect(second).toBe(first);
  });

  it("saves nothing when the check for an expense the user has is refused", async () => {
    h.check.mockResolvedValue(refused("changed_elsewhere"));
    show();
    await type(supplier(), "Acme");
    await addLine("Rent", "100");
    await save();
    expect(screen.getByText(en.saleErrors.changedElsewhere)).toBeTruthy();
    expect(h.create).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("shows the expense the user has already and saves as new on request (B21)", async () => {
    const match = {
      kind: "same",
      intro: "introSame",
      items: [
        {
          id: "e1",
          type: "purchase",
          number: "A1",
          day: "2026-12-14",
          amount: "124.00",
          currency: "EUR",
          differences: [],
        },
      ],
      more: 0,
    };
    h.check.mockResolvedValueOnce({ ok: true, data: { match } });
    show();
    await type(supplier(), "Acme");
    await addLine("Rent", "100");
    await save();
    expect(screen.getByTestId("expense-match-panel")).toBeTruthy();
    await click(en.expenses.match.separate);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.check).toHaveBeenCalledTimes(1);
  });

  it("counts a file that is there already as added, after a lost answer", async () => {
    h.upload.mockResolvedValue(read({ extractedData: unread }));
    h.add.mockResolvedValue(refused("already_attached"));
    h.check.mockResolvedValueOnce({
      ok: true,
      data: {
        match: {
          kind: "same",
          intro: "introSame",
          items: [
            {
              id: "e1",
              type: "purchase",
              number: "A1",
              day: "2026-12-14",
              amount: "124.00",
              currency: "EUR",
              differences: [],
            },
          ],
          more: 0,
        },
      },
    });
    show();
    await upload();
    await addLine("Rent", "100");
    await save();
    await click(en.expenses.match.addFile);
    expect(h.add.mock.calls).toEqual([
      [{ documentId: "e1", fileId: read().data.fileId }],
    ]);
    expect(h.push).toHaveBeenCalledWith("/expenses/e1");
  });

  it("links to the expense that has the uploaded file (B22)", async () => {
    h.upload.mockResolvedValue(
      refused("file_in_use", { path: "documentId", message: "e9" }),
    );
    show();
    await upload();
    const [, options] = h.toastError.mock.calls[0];
    options.action.onClick();
    expect(h.push).toHaveBeenCalledWith("/expenses/e9");
  });

  it("opens empty with the file attached when nothing is readable", async () => {
    h.upload.mockResolvedValue(read({ extractedData: unread }));
    show();
    await upload();
    expect(screen.getByText("r.pdf")).toBeTruthy();
    expect(screen.getByText(en.expenses.itemRequired)).toBeTruthy();
    expect((supplier() as HTMLInputElement).value).toBe("Supplier SA");
    await save();
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe("editing an expense", () => {
  it("sends the form and how it was opened, with the version", async () => {
    show(editOf(storedBill()));
    await type(screen.getByLabelText(en.expenses.notes), "for the office");
    await save();
    // Only what differs from the opened form is sent.
    expect(h.update.mock.calls[0][0]).toEqual({
      id: storedBill().id,
      version: "3",
      internalNotes: "for the office",
    });
  });

  it("keeps what was typed when it was saved elsewhere meanwhile (B24)", async () => {
    h.update.mockResolvedValue(refused("changed_elsewhere"));
    show(editOf(storedBill()));
    await type(screen.getByLabelText(en.expenses.notes), "kept");
    await save();
    expect(screen.getByText(en.saleErrors.changedElsewhere)).toBeTruthy();
    expect(
      (screen.getByLabelText(en.expenses.notes) as HTMLTextAreaElement).value,
    ).toBe("kept");
    expect(h.push).not.toHaveBeenCalled();
  });

  it("takes the net and VAT a person reads off the document (B65)", async () => {
    show(editOf(storedBill({ amountsMode: "recorded" })));
    await type(byId("netAmount"), "91,94");
    await type(byId("vatAmount"), "22.06");
    await save();
    expect(h.update.mock.calls[0][0].lines[0]).toMatchObject({
      netAmount: "91.94",
      taxes: [{ amount: "22.06" }],
    });
  });

  it("asks for the VAT of a line that had one, never dropping it", async () => {
    show(editOf(storedBill({ amountsMode: "recorded" })));
    await type(byId("vatAmount"), "");
    await save();
    expect(h.update).not.toHaveBeenCalled();
    expect(screen.getByText(en.expenses.checkValue)).toBeTruthy();
  });

  it("says a bill paid in parts has no paid date to change", () => {
    show(editOf(storedBill(), { paidOnMode: "inParts" }));
    expect(screen.getByText(en.expenses.paidInParts)).toBeTruthy();
  });

  it("asks the rate of a foreign currency (B27)", () => {
    show(
      editOf(storedBill({ currencyCode: "USD", exchangeRate: "0.92000000" })),
    );
    expect(
      (document.getElementById("sale-rate") as HTMLInputElement).value,
    ).toBe("0.92");
  });
});

describe("a price with more than 2 decimals", () => {
  const bill = () => {
    const stored = storedBill();
    return storedBill({
      lines: [
        { ...stored.lines[0], quantity: "1000.0000", unitPrice: "0.123400" },
      ],
    });
  };

  it("is shown whole, and lets the expense be saved", async () => {
    show(editOf(bill()));
    const price = screen.getByRole("textbox", { name: "Unit price" });
    expect((price as HTMLInputElement).value).toBe("0.1234");
    await type(screen.getByLabelText(en.expenses.notes), "kept price");
    await save();
    // The lines did not change, so the stored price is not sent again.
    expect(h.update.mock.calls[0][0]).not.toHaveProperty("lines");
  });

  it("can be typed", async () => {
    show();
    await type(supplier(), "Acme");
    await addLine("Power", "0.1234");
    await type(screen.getByRole("textbox", { name: "Qty" }), "1000");
    expect(screen.getAllByText(/123\.40/).length).toBeGreaterThan(0);
    await save();
    expect(h.create.mock.calls[0][0].lines[0].unitPrice).toBe("0.1234");
  });
});

describe("a supplier credit", () => {
  const bills = [
    {
      id: "44444444-4444-4444-8444-444444444444",
      label: "A-1, Acme",
      contactId: null,
      supplierName: "Acme",
      supplierTaxId: "",
      currencyCode: "EUR",
      categoryId: null,
      left: "124.00",
    },
  ];
  const initial = {
    ...emptyFields("EUR", "2026-12-30"),
    supplierName: "Acme",
  };

  it("names the bill, what it can still take, and takes no payment date (B13)", async () => {
    h.credit.mockResolvedValue(
      refused("over_credit", { path: "remaining", message: "124.00" }),
    );
    show({ initial, credit: { bills, billId: bills[0].id } });
    expect(
      screen.getByText("This expense can still be credited €124.00."),
    ).toBeTruthy();
    expect(screen.queryByText(en.expenses.paymentDate)).toBeNull();
    await addLine("Return", "200");
    await save();
    expect(h.credit.mock.calls[0][0].credits).toEqual([
      { documentId: bills[0].id },
    ]);
    expect(screen.getByRole("alert").textContent).toContain("124");
  });

  it("takes a file, uploaded as a credit's", async () => {
    h.upload.mockResolvedValue(
      read({ fileId: "66666666-6666-4666-8666-666666666666" }),
    );
    h.credit.mockResolvedValue({ ok: true, data: { id: "c1" } });
    show({ initial, credit: { bills } });

    await upload();
    await addLine("Return", "62");
    await save();

    expect(h.upload.mock.calls[0][0].get("for")).toBe("supplier_credit");
    expect(h.credit.mock.calls[0][0].fileId).toBe(
      "66666666-6666-4666-8666-666666666666",
    );
  });

  it("is where a credit note's file is sent from the bill form", async () => {
    h.upload.mockResolvedValue(
      refused("waits_as_credit_note", { path: "inboxId", message: "i1" }),
    );
    show();

    await upload();

    const [words, options] = h.toastError.mock.calls[0];
    expect(words).toBe(en.saleErrors.waitsAsCreditNote);
    options.action.onClick();
    expect(h.push).toHaveBeenCalledWith("/expenses/new?inbox=i1");
  });

  const readAsCredit = read({
    fileId: "77777777-7777-4777-8777-777777777777",
    fileName: "r.pdf",
    fileSize: 1,
    creditNote: true,
    supplierMatch: null,
    extractedData: {
      vendorName: "Acme",
      vendorVat: null,
      documentNumber: "CN-1",
      date: "2026-12-30",
      totalAmount: "62.00",
      netAmount: null,
      vatAmount: null,
      currency: "EUR",
      description: null,
      categoryId: null,
      lineItems: [],
    },
  });

  it("never lets a file read as a credit note fill the bill form", async () => {
    h.upload.mockResolvedValue(readAsCredit);
    show();

    await upload();

    expect(screen.getByRole("alert").textContent).toContain(
      en.saleErrors.waitsAsCreditNote,
    );
    expect((supplier() as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("r.pdf")).toBeNull();
    const [, options] = h.toastError.mock.calls[0];
    options.action.onClick();
    expect(h.push).toHaveBeenCalledWith("/expenses/new?credit");
  });

  it("takes that file in the credit form, without looking for a bill like it", async () => {
    h.upload.mockResolvedValue(readAsCredit);
    show({ initial, credit: { bills } });

    await upload();

    expect(screen.getByText("r.pdf")).toBeTruthy();
    expect(h.check).not.toHaveBeenCalled();
  });

  it("shows the one the user has already and saves it as another on request", async () => {
    const match = {
      kind: "same",
      intro: "introSame",
      items: [
        {
          id: "c1",
          type: "purchase",
          number: "C1",
          day: "2026-12-14",
          amount: "124.00",
          currency: "EUR",
          differences: [],
        },
      ],
      more: 0,
    };
    h.check.mockResolvedValueOnce({ ok: true, data: { match } });
    h.credit.mockResolvedValueOnce({ ok: true, data: { id: "c2" } });
    show({ initial, credit: { bills } });
    await addLine("Return", "50");
    await save();
    await click(en.expenses.match.separate);
    expect(h.credit).toHaveBeenCalledTimes(1);
    expect(h.check).toHaveBeenCalledTimes(1);
  });
});

describe("an inbox file whose purchase is booked meanwhile", () => {
  const bill = "44444444-4444-4444-8444-444444444444";
  const booked = (own: boolean) => ({
    ok: true,
    data: { kind: "booked", id: bill, own },
  });
  /** The typed form, saved once; the panel is what the answer shows. */
  async function saved() {
    show({ inbox: { id: "item-1", checkTotal: null } });
    await type(supplier(), "Acme");
    await addLine("Rent", "100");
    await save();
  }
  const expectStaysWithTheLink = () => {
    const panel = screen.getByTestId("inbox-booked");
    expect(panel.textContent).toContain(en.saleErrors.inboxBooked);
    expect(panel.querySelector("a")?.getAttribute("href")).toBe(
      `/expenses/${bill}`,
    );
    expect(screen.getByDisplayValue("Rent")).toBeTruthy();
    expect(h.push).not.toHaveBeenCalled();
  };

  it("Save says so with the link and keeps what was typed", async () => {
    h.book.mockResolvedValue(booked(true));
    await saved();
    expectStaysWithTheLink();
  });

  it("Add my file to it says the same, not that something changed", async () => {
    h.book.mockResolvedValue(booked(false));
    h.link.mockResolvedValue(booked(true));
    await saved();
    await click(en.expenses.match.addFile);
    expectStaysWithTheLink();
    expect(screen.queryByText(en.saleErrors.changedElsewhere)).toBeNull();
    expect(
      screen.queryByRole("button", { name: en.expenses.match.addFile }),
    ).toBeNull();
  });

  it("Save as separate expense says the same", async () => {
    h.book.mockResolvedValueOnce(booked(false)).mockResolvedValue(booked(true));
    await saved();
    await click(en.expenses.match.separate);
    expect(h.book.mock.lastCall?.[0].isNew).toBe(true);
    expectStaysWithTheLink();
  });
});
