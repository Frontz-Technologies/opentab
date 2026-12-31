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
import { format, parseISO } from "date-fns";
import en from "../../messages/en.json";
import { NumberFormatProvider } from "../../components/providers/number-format-provider";
import {
  BillForm,
  type BillFormProps,
} from "@/app/(app)/expenses/new/bill-form";
import { emptyFields } from "@/app/(app)/expenses/new/form-values";
import { fieldsOfBill } from "@/app/(app)/expenses/new/stored-fields";
import { storedBill } from "./bill-detail-fixture";

// What the form does by itself: the supplier it picks from a tax ID, and the
// rate it shows. Neither may change what a stored expense holds.

const h = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  find: vi.fn(),
  rate: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/bill-actions", () => ({
  addDocumentFile: vi.fn(),
  createBill: h.create,
  updateBill: h.update,
  createSupplierCredit: vi.fn(),
  checkBillMatch: vi.fn(async () => ({ ok: true, data: { match: null } })),
}));
vi.mock("@/app/(app)/expenses/upload-actions", () => ({
  uploadReceipt: vi.fn(),
}));
vi.mock("@/app/(app)/expenses/bill-supplier-actions", () => ({
  findContactByTaxId: async (input: unknown) => ({
    ok: true,
    data: { contact: await h.find(input) },
  }),
  addSupplierContact: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({ getSaleRate: h.rate }));
vi.mock("@/app/(app)/contacts/actions", () => ({ createContact: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/components/ui/date-picker", () => ({
  DatePicker: (p: {
    value?: Date;
    onChange: (d?: Date) => void;
    ariaLabel?: string;
  }) => (
    <input
      aria-label={p.ariaLabel}
      value={p.value ? format(p.value, "yyyy-MM-dd") : ""}
      onChange={(e) =>
        p.onChange(e.target.value ? parseISO(e.target.value) : undefined)
      }
    />
  ),
}));

const show = (over: Partial<BillFormProps>) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value="us">
        <BillForm
          contacts={[]}
          groups={[]}
          categories={[]}
          baseCurrency="EUR"
          defaultTaxRate="24"
          initial={emptyFields("EUR", "2026-12-30")}
          stored={{ recorded: false, extras: {} }}
          {...over}
        />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );

/** A USD bill of 100.00 booked at 0.90, its supplier named with a tax ID. */
const usd = () => {
  const bill = storedBill({
    currencyCode: "USD",
    exchangeRate: "0.90000000",
    counterpartyTaxId: "EL123456789",
    contactId: null,
  });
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
    },
  };
};

const contact = (currency: string) => ({
  id: "55555555-5555-4555-8555-555555555555",
  displayName: "Acme Contact",
  vatNumber: "EL123456789",
  defaultCurrency: currency,
});
// The tax ID lookup is debounced: waiting is how a test proves it did not run.
const later = () =>
  // eslint-disable-next-line no-restricted-syntax -- proves nothing happened
  act(() => new Promise((r) => setTimeout(r, 450)));
const type = (el: Element, value: string) =>
  act(async () => fireEvent.change(el, { target: { value } }));
const save = () =>
  act(async () => fireEvent.click(screen.getByTestId("expense-save")));
const rateField = () =>
  document.getElementById("sale-rate") as HTMLInputElement;
const vatField = () => screen.getByPlaceholderText("VAT / Tax ID");

beforeEach(() => {
  h.update.mockResolvedValue({ ok: true, data: { id: "e1" } });
  h.create.mockResolvedValue({ ok: true, data: { id: "new" } });
  h.rate.mockResolvedValue({ ok: true, data: { rate: "0.95" } });
  h.find.mockResolvedValue(contact("EUR"));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a stored expense whose supplier is now a saved contact", () => {
  it("is not given that contact or its currency by opening it", async () => {
    show(usd());
    await later();
    await type(screen.getByLabelText(en.expenses.notes), "for the office");
    await save();
    const [values] = h.update.mock.calls[0];
    // Only the note is sent: no contact, currency or rate.
    expect(values).toEqual({
      id: storedBill().id,
      version: "3",
      internalNotes: "for the office",
    });
  });

  it("keeps its currency when the person types the tax ID", async () => {
    show(usd());
    await type(vatField(), "EL12345678");
    await type(vatField(), "EL123456789");
    await later();
    await save();
    const [[values]] = h.update.mock.calls;
    expect(values).toMatchObject({ contactId: contact("EUR").id });
    expect(values).not.toHaveProperty("currencyCode");
    expect(values).not.toHaveProperty("exchangeRate");
  });
});

describe("the rate the form shows", () => {
  it("is named as no number when it is mistyped, and nothing is saved", async () => {
    h.find.mockResolvedValue(null);
    show(usd());
    await type(rateField(), "0.9.1");
    await save();
    expect(screen.getByText(en.saleErrors.rateInvalid)).toBeTruthy();
    expect(h.update).not.toHaveBeenCalled();
  });

  it("is the new date's after the date moved, and is what is saved", async () => {
    h.find.mockResolvedValue(null);
    show(usd());
    await type(screen.getByLabelText(en.expenses.expenseDate), "2026-12-01");
    await later();
    expect(rateField().value).toBe("0.95");
    await save();
    expect(h.update.mock.calls[0][0]).toMatchObject({ exchangeRate: "0.95" });
  });

  it("is the stored one again when the date goes back", async () => {
    show(usd());
    const date = () => screen.getByLabelText(en.expenses.expenseDate);
    await type(date(), "2026-12-01");
    await later();
    await type(date(), "2026-12-14");
    await later();
    expect(rateField().value).toBe("0.9");
  });

  it("stays as typed when the date moves", async () => {
    show(usd());
    await type(rateField(), "0.91");
    await type(screen.getByLabelText(en.expenses.expenseDate), "2026-12-01");
    await later();
    expect(rateField().value).toBe("0.91");
  });

  it("stays when the contact's currency is the one of the form", async () => {
    h.find.mockResolvedValue(contact("USD"));
    show({ initial: emptyFields("USD", "2026-12-30") });
    await later();
    await type(vatField(), "EL123456789");
    await later();
    expect(rateField().value).toBe("0.95");
  });
});
