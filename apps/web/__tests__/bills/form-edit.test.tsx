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
  push: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/bill-actions", () => ({
  addDocumentFile: h.add,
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

beforeEach(() => {
  vi.clearAllMocks();
  h.update.mockResolvedValue({ ok: true, data: { id: "x" } });
});
afterEach(cleanup);

const recorded = () => editOf(storedBill({ amountsMode: "recorded" }));
const locked = (over = {}) =>
  editOf(storedBill({ amountsMode: "recorded" }), { locked: true, ...over });
const sent = () => h.update.mock.calls[0][0].lines;

describe("an expense whose total a received record states", () => {
  it("takes a new split and new lines, with the currency held", async () => {
    show(locked());
    expect(screen.getByText(en.expenses.totalLocked)).toBeTruthy();
    expect(byId("netAmount").closest("fieldset")?.disabled).not.toBe(true);
    await type(byId("netAmount"), "110.71");
    await type(byId("taxRate"), "12");
    await type(byId("vatAmount"), "13.29");
    await save();
    expect(sent()[0]).toMatchObject({
      netAmount: "110.71",
      taxes: [{ rate: "12", amount: "13.29" }],
    });
  });

  it("points at the to-do when the record shows another amount", () => {
    show(locked({ mismatch: true }));
    const link = screen.getByRole("link", { name: en.expenses.lockedFix });
    expect(link.getAttribute("href")).toBe("/inbox");
    expect(screen.queryByText(en.expenses.lockedReplace)).toBeNull();
  });

  it("says how to change the amount when there is no to-do", () => {
    show(locked());
    expect(screen.getByText(en.expenses.lockedReplace)).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: en.expenses.lockedFix }),
    ).toBeNull();
  });
});

describe("the lines of a recorded expense", () => {
  const field = (suffix: string, i: number) =>
    document.querySelectorAll<HTMLInputElement>(`[id$="-${suffix}"]`)[i];

  it("gets a second line, with its own amounts", async () => {
    show(recorded());
    await click(en.invoices.addItem);
    await type(field("name", 1), "Stamp");
    await type(field("unitPrice", 1), "2");
    await type(field("netAmount", 1), "2");
    await save();
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toMatchObject({
      name: "Stamp",
      quantity: "1",
      netAmount: "2",
    });
    // No VAT was typed for it, so none is made up.
    expect(sent()[1].taxes).toEqual([]);
  });

  it("loses a line, but never its last one", async () => {
    show(recorded());
    const remove = () =>
      screen.queryAllByRole("button", { name: en.expenses.removeLine });
    expect(remove()).toHaveLength(0);
    await click(en.invoices.addItem);
    expect(remove()).toHaveLength(2);
    await act(async () => fireEvent.click(remove()[1]));
    expect(remove()).toHaveLength(0);
  });

  it("shows what the typed lines add up to", async () => {
    show(recorded());
    await type(byId("netAmount"), "50");
    await type(byId("vatAmount"), "12");
    expect(screen.getByTestId("recorded-total").textContent).toContain("62.00");
  });
});

describe("the category of an expense", () => {
  it("can be cleared again", async () => {
    const category = {
      id: "55555555-5555-4555-8555-555555555555",
      name: "Rent",
      groupCode: "other",
    };
    show({
      ...editOf(storedBill({ categoryId: category.id })),
      categories: [category as never],
    });
    await click(en.expenses.clearCategory);
    await save();
    expect(h.update.mock.calls[0][0].categoryId).toBeNull();
  });
});

describe("an expense with tax withheld", () => {
  it("shows what is left to pay under its lines", () => {
    const bill = storedBill();
    bill.lines[0].taxes.push({
      taxType: "withholding",
      categoryCode: null,
      rate: "20.0000",
      exemptionReasonCode: null,
      exemptionReasonText: null,
      baseAmount: "100.00",
      amount: "20.00",
    } as never);
    show(editOf(bill));
    const text = screen.getByTestId("other-taxes").textContent;
    expect(text).toContain("20.00");
    expect(text).toContain("104.00");
  });
});

describe("leaving the form", () => {
  it("asks before typed work is lost on Cancel", async () => {
    show(editOf(storedBill()));
    await type(screen.getByLabelText(en.expenses.notes), "typed");
    await act(async () =>
      fireEvent.click(screen.getByRole("link", { name: en.common.cancel })),
    );
    expect(screen.getByText(en.common.unsavedChangesTitle)).toBeTruthy();
    expect(h.push).not.toHaveBeenCalled();
  });
});
