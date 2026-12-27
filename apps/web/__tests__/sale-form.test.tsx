// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({
  lines: [] as unknown[],
  draft: vi.fn(),
  publish: vi.fn(),
  push: vi.fn(),
  rate: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/app/(app)/invoices/sale-form-actions", () => ({
  createSaleDraft: h.draft,
  createAndPublishSale: h.publish,
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({ saleRate: h.rate }));

vi.mock("@/components/ui/date-picker", async () => {
  const { format } = await import("date-fns");
  return {
    DatePicker: ({
      value,
      onChange,
      ariaLabel,
    }: {
      value?: Date;
      onChange: (d: Date | undefined) => void;
      ariaLabel?: string;
    }) => (
      <input
        aria-label={ariaLabel}
        value={value ? format(value, "yyyy-MM-dd") : ""}
        onChange={(e) =>
          onChange(
            e.target.value ? new Date(`${e.target.value}T00:00:00`) : undefined,
          )
        }
      />
    ),
  };
});

vi.mock("@/components/ui/currency-combobox", () => ({
  CurrencyCombobox: ({ value, onChange }: any) => (
    <select
      aria-label="currency"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="EUR">EUR</option>
      <option value="USD">USD</option>
      <option value="JPY">JPY</option>
    </select>
  ),
}));

vi.mock("@/app/(app)/invoices/new/sale-client-field", () => ({
  SaleClientField: ({
    contacts,
    onSelect,
    error,
  }: {
    contacts: Array<{ id: string; displayName: string }>;
    onSelect: (c: { id: string; displayName: string }) => void;
    error?: string;
  }) => (
    <>
      {contacts.map((c) => (
        <button key={c.id} onClick={() => onSelect(c)}>
          pick {c.displayName}
        </button>
      ))}
      {error && <p>{error}</p>}
    </>
  ),
}));

vi.mock("@/components/invoicing/line-items-builder", () => ({
  useFocusFirstInvalid: () => {},
  LineItemsBuilder: ({
    items,
    onChange,
    footerTotals,
  }: {
    items: Array<{ taxAmount: string; lineTotal: string }>;
    onChange: (items: unknown[]) => void;
    footerTotals?: { subtotal: number; tax: number; total: number };
  }) => (
    <>
      <button onClick={() => onChange(h.lines)}>add lines</button>
      <output data-testid="totals">
        {footerTotals
          ? `${footerTotals.subtotal.toFixed(2)}|${footerTotals.tax.toFixed(2)}|${footerTotals.total.toFixed(2)}`
          : ""}
      </output>
      {items.map((item, i) => (
        <p key={i} data-testid="line">
          {`${item.taxAmount}|${item.lineTotal}`}
        </p>
      ))}
    </>
  ),
}));

import { SaleForm } from "@/app/(app)/invoices/new/sale-form";

const contacts = [
  {
    id: "c1",
    displayName: "Acme",
    defaultCurrency: null,
    defaultPaymentTerms: 30,
  },
  {
    id: "c2",
    displayName: "Beta",
    defaultCurrency: null,
    defaultPaymentTerms: null,
  },
];

const item = (
  quantity: string,
  unitPrice: string,
  taxRate: string,
  id = "i",
) => ({
  id,
  productId: "",
  sortOrder: 0,
  name: "Work",
  description: "",
  quantity,
  unitPrice,
  unit: "",
  taxCategory: "standard",
  taxRate,
  taxAmount: "0",
  lineTotal: "0",
});

function renderForm() {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleForm
        contacts={contacts}
        products={[]}
        baseCurrency="EUR"
        defaultTaxRate="24"
        today="2026-12-01"
      />
    </NextIntlClientProvider>,
  );
}

const totals = () => screen.getByTestId("totals").textContent;

const addLines = (...lines: unknown[]) => {
  h.lines = lines;
  fireEvent.click(screen.getByRole("button", { name: "add lines" }));
};

const due = () =>
  (screen.getByRole("textbox", { name: "Due date" }) as HTMLInputElement).value;

const issueInput = () => screen.getByRole("textbox", { name: "Issue date" });

beforeEach(() => {
  h.rate.mockResolvedValue({ ok: true, rate: "0.92000000" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.lines = [];
});

describe("totals on screen: what the form shows is what the server stores", () => {
  it("sums the lines excluding VAT", () => {
    renderForm();
    addLines(
      item("1", "0.10", "24", "i1"),
      item("1", "0.10", "24", "i2"),
      item("1", "0.10", "24", "i3"),
    );
    expect(totals()).toBe("0.30|0.07|0.37");
  });

  it("divides VAT out of the prices when they include VAT", () => {
    renderForm();
    addLines(
      item("1", "1.00", "24", "i1"),
      item("1", "1.00", "24", "i2"),
      item("1", "1.00", "24", "i3"),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Prices include VAT" }),
    );
    expect(totals()).toBe("2.42|0.58|3.00");
    expect(screen.getAllByTestId("line").map((el) => el.textContent)).toEqual([
      "0.19|1.00",
      "0.19|1.00",
      "0.20|1.00",
    ]);
  });

  it("keeps each line's own VAT rate", () => {
    renderForm();
    addLines(item("2.5", "19.99", "24", "a"), item("1", "10.05", "13", "b"));
    expect(totals()).toBe("60.03|13.31|73.34");
    expect(screen.getAllByTestId("line").map((el) => el.textContent)).toEqual([
      "12.00|61.98",
      "1.31|11.36",
    ]);
  });

  it("rounds to the currency's minor units (JPY has none)", () => {
    renderForm();
    fireEvent.change(screen.getByLabelText("currency"), {
      target: { value: "JPY" },
    });
    addLines(item("1", "100.50", "0"));
    expect(totals()).toBe("101.00|0.00|101.00");
  });

  it("re-reads the same prices as exclusive and as inclusive", () => {
    renderForm();
    addLines(item("1", "124.00", "24"));
    expect(totals()).toBe("124.00|29.76|153.76");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Prices include VAT" }),
    );
    expect(totals()).toBe("100.00|24.00|124.00");
  });
});

describe("the due date follows the terms of the client", () => {
  it("starts empty and follows the client's terms from the issue date", () => {
    renderForm();
    expect(due()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    expect(due()).toBe("2026-12-31");
  });

  it("moves with the issue date while untouched", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.change(issueInput(), { target: { value: "2026-12-02" } });
    expect(due()).toBe("2027-01-01");
  });

  it("stays empty for a client without terms", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Beta" }));
    expect(due()).toBe("");
  });

  it("keeps the date the user typed when the issue date changes", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Due date" }), {
      target: { value: "2026-12-15" },
    });
    expect(due()).toBe("2026-12-15");
    fireEvent.change(issueInput(), { target: { value: "2026-12-02" } });
    expect(due()).toBe("2026-12-15");
  });

  it("stays cleared when the user clears it and the issue date changes", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Due date" }), {
      target: { value: "" },
    });
    expect(due()).toBe("");
    fireEvent.change(issueInput(), { target: { value: "2026-12-02" } });
    expect(due()).toBe("");
  });

  it("alerts when the due date is before the issue date", () => {
    renderForm();
    fireEvent.change(screen.getByRole("textbox", { name: "Due date" }), {
      target: { value: "2026-11-30" },
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "The due date is before the issue date.",
    );
  });
});
