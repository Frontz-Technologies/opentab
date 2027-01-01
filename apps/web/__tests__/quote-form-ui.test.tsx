// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({
  lines: [] as unknown[],
  quote: vi.fn(),
  push: vi.fn(),
  rate: vi.fn(),
}));

// The inputs are built in the browser; `sale-form-input.test.ts` covers them.
vi.mock("@/lib/invoicing/client", async (original) => ({
  ...(await original<typeof import("@/lib/invoicing/client")>()),
  toSaleInput: (form: unknown) => form,
  toQuoteInput: (form: unknown) => form,
  toCreditInput: (form: unknown) => form,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/app/(app)/invoices/sale-form-actions", () => ({
  createQuote: h.quote,
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({ getSaleRate: h.rate }));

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
  CurrencyCombobox: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (code: string) => void;
  }) => (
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
      <select aria-label="Client">
        <option value="" />
        {contacts.map((c) => (
          <option key={c.id} value={c.id}>
            {c.displayName}
          </option>
        ))}
      </select>
      {contacts.map((c) => (
        <button key={c.id} onClick={() => onSelect(c)}>
          pick {c.displayName}
        </button>
      ))}
      {error && <p>{error}</p>}
    </>
  ),
}));

vi.mock("@/components/invoicing/line-items-builder", async () => {
  const { Fragment, useEffect } = await import("react");
  return {
    useFocusFirstInvalid: (
      root: { current: HTMLElement | null },
      signal: number,
    ) => {
      useEffect(() => {
        if (signal > 0)
          root.current
            ?.querySelector<HTMLElement>(
              '[aria-invalid="true"], [data-invalid]',
            )
            ?.focus();
      }, [root, signal]);
    },
    LineItemsBuilder: ({
      items,
      onChange,
      footerTotals,
      lineErrors,
      renderRowExtra,
    }: {
      items: Array<{
        id: string;
        taxAmount: string;
        lineTotal: string;
      }>;
      onChange: (items: unknown[]) => void;
      footerTotals?: { subtotal: number; tax: number; total: number };
      renderRowExtra?: (item: never, index: number) => ReactNode;
      lineErrors?: {
        rows: Array<string[] | undefined>;
        total: boolean;
      } | null;
    }) => (
      <>
        <button onClick={() => onChange(h.lines)}>add lines</button>
        <p data-testid="line-errors">
          {JSON.stringify({
            rows: lineErrors?.rows ?? null,
            total: lineErrors?.total ?? false,
          })}
        </p>
        <output data-testid="totals">
          {footerTotals
            ? `${footerTotals.subtotal.toFixed(2)}|${footerTotals.tax.toFixed(2)}|${footerTotals.total.toFixed(2)}`
            : ""}
        </output>
        {items.map((item, i) => (
          <Fragment key={i}>
            <p
              data-testid="line"
              tabIndex={
                lineErrors?.rows[i]?.length || lineErrors?.total
                  ? -1
                  : undefined
              }
              data-invalid={
                lineErrors?.rows[i]?.length || lineErrors?.total
                  ? ""
                  : undefined
              }
            >{`${item.taxAmount}|${item.lineTotal}`}</p>
            {renderRowExtra?.(item as never, i)}
          </Fragment>
        ))}
      </>
    ),
  };
});

vi.mock("@/components/ui/select", () => ({
  Select: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectTrigger: ({
    children,
    ...rest
  }: {
    children: React.ReactNode;
  } & Record<string, unknown>) => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  SelectItem: ({ children }: { children: React.ReactNode }) => (
    <option>{children}</option>
  ),
}));

import { SaleForm } from "@/app/(app)/invoices/new/sale-form";

const contacts = [
  {
    id: "00000000-0000-4000-8000-0000000000c1",
    displayName: "Acme",
    defaultCurrency: null,
    defaultPaymentTerms: 30,
  },
  {
    id: "00000000-0000-4000-8000-0000000000c2",
    displayName: "Beta",
    defaultCurrency: "USD",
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
  unitCode: "",
  categoryCode: "S",
  taxRate,
  taxAmount: "0",
  lineTotal: "0",
});

function renderForm(today = "2026-12-01") {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleForm
        kind="quote"
        contacts={contacts}
        products={[]}
        baseCurrency="EUR"
        defaultTaxRate="24"
        today={today}
      />
    </NextIntlClientProvider>,
  );
}

const totals = () => screen.getByTestId("totals").textContent;

const addLines = (...lines: unknown[]) => {
  h.lines = lines;
  fireEvent.click(screen.getByRole("button", { name: "add lines" }));
};

const validUntil = () =>
  (
    screen.getByRole("textbox", {
      name: en.quotes.validUntil,
    }) as HTMLInputElement
  ).value;

const issueInput = () => screen.getByRole("textbox", { name: "Issue date" });

const draftBtn = () => screen.getByRole("button", { name: "Save draft" });

const alerts = () =>
  screen.getAllByRole("alert").map((el) => el.textContent ?? "");

const lineErrors = () =>
  JSON.parse(screen.getByTestId("line-errors").textContent ?? "{}") as {
    rows: Array<string[] | undefined>;
    total: boolean;
  };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.lines = [];
});

describe("the valid-until date", () => {
  it("is marked as required, like the issue date", () => {
    renderForm();
    const label = (name: string) =>
      screen.getByText(name, { selector: "label", exact: false }).textContent;
    expect(label(en.quotes.validUntil)).toBe(`${en.quotes.validUntil} *`);
  });

  it("is filled 30 days after today", () => {
    renderForm();
    expect(validUntil()).toBe("2026-12-31");
  });

  it("follows the issue date until the user changes it", () => {
    renderForm();
    fireEvent.change(issueInput(), { target: { value: "2026-12-02" } });
    expect(validUntil()).toBe("2027-01-01");
    fireEvent.change(
      screen.getByRole("textbox", { name: en.quotes.validUntil }),
      {
        target: { value: "2026-12-15" },
      },
    );
    fireEvent.change(issueInput(), { target: { value: "2026-12-03" } });
    expect(validUntil()).toBe("2026-12-15");
  });

  it("shows an error when it is before the issue date", () => {
    renderForm();
    fireEvent.change(
      screen.getByRole("textbox", { name: en.quotes.validUntil }),
      {
        target: { value: "2026-11-30" },
      },
    );
    expect(screen.getByRole("alert").textContent).toBe(
      en.saleErrors.validBeforeIssue,
    );
  });
});

describe("saving", () => {
  it("refuses a 0% line without its reason, at that line's field", async () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("1", "10.00", "0", "a"));
    fireEvent.click(draftBtn());
    expect(
      screen.getByText(en.vatExemption.required.replace("{line}", "1")),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByLabelText(`${en.vatExemption.label} 1`),
    );
    expect(h.quote).not.toHaveBeenCalled();
  });

  it("refuses a foreign currency without a rate and marks the rate field", async () => {
    h.rate.mockResolvedValue({ ok: false });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.change(screen.getByRole("combobox", { name: "currency" }), {
      target: { value: "USD" },
    });
    addLines(item("1", "100.00", "24"));
    fireEvent.click(draftBtn());
    await waitFor(() => expect(alerts()).toContain(en.saleErrors.rateRequired));
    // The field itself is the marked one.
    expect(
      document.getElementById("sale-rate")?.getAttribute("aria-invalid"),
    ).toBe("true");
    expect(h.quote).not.toHaveBeenCalled();
  });

  it("says that a mistyped rate is not a number", async () => {
    h.rate.mockResolvedValue({ ok: false });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.change(screen.getByRole("combobox", { name: "currency" }), {
      target: { value: "USD" },
    });
    addLines(item("1", "100.00", "24"));
    fireEvent.change(document.getElementById("sale-rate")!, {
      target: { value: "0.8.1" },
    });
    fireEvent.click(draftBtn());
    await waitFor(() => expect(alerts()).toContain(en.saleErrors.rateInvalid));
    expect(h.quote).not.toHaveBeenCalled();
  });

  const ready = () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("2", "50.00", "24"));
  };

  it("calls createQuote with validUntil and no dueDate", async () => {
    h.quote.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    ready();
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.quote).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const arg = h.quote.mock.calls[0][0] as Record<string, unknown>;
    expect(arg.validUntil).toBe("2026-12-31");
    expect("dueDate" in arg).toBe(false);
    expect(arg.contactId).toBe("00000000-0000-4000-8000-0000000000c1");
    expect(arg.issueDate).toBe("2026-12-01");
  });

  it("blocks the save when valid until is empty", async () => {
    h.quote.mockResolvedValue({ ok: true, data: { id: "q1" } });
    ready();
    fireEvent.change(
      screen.getByRole("textbox", { name: en.quotes.validUntil }),
      {
        target: { value: "" },
      },
    );
    fireEvent.click(draftBtn());
    await vi.waitFor(
      () => expect(alerts()).toContain(en.quotes.validUntilRequired),
      { timeout: 5_000 },
    );
    expect(h.quote).not.toHaveBeenCalled();
  });
});

describe("the shared line builder behaviours", () => {
  it("blocks the save on an empty quantity and names it", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("", "100", "24"));
    fireEvent.click(draftBtn());
    expect(h.quote).not.toHaveBeenCalled();
    expect(lineErrors().rows[0]).toContain("quantity");
    expect(document.activeElement).toBe(screen.getByTestId("line"));
  });

  it("blocks the save on an empty price", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("2", "", "24"));
    fireEvent.click(draftBtn());
    expect(h.quote).not.toHaveBeenCalled();
    expect(lineErrors().rows[0]).toContain("unitPrice");
  });

  it("names a blank issue date, even when a line is wrong too", () => {
    renderForm("");
    addLines(item("", "100", "24"));
    fireEvent.click(draftBtn());
    expect(h.quote).not.toHaveBeenCalled();
    expect(alerts()).toContain(en.invoices.issueDateRequired);
    expect(lineErrors().rows[0]).toContain("quantity");
  });

  it("shows the total that is saved", () => {
    h.quote.mockResolvedValue({ ok: true, data: { id: "q1" } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("3", "33.33", "24"));
    // 3 x 33.33 = 99.99, plus 24% = 24.00 (23.9976 rounded).
    expect(totals()).toBe("99.99|24.00|123.99");
  });

  it("names a line whose total does not fit", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("2", "5000000000.00", "24"));
    fireEvent.click(draftBtn());
    expect(h.quote).not.toHaveBeenCalled();
    expect(lineErrors().rows[0]).toContain("amount");
  });

  it("names the total when only the sum of the lines is too large", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(
      item("1", "5500000000.00", "24"),
      item("1", "5500000000.00", "24"),
    );
    fireEvent.click(draftBtn());
    expect(h.quote).not.toHaveBeenCalled();
    const errors = lineErrors();
    expect(errors.total).toBe(true);
    expect(errors.rows.every((r) => !r)).toBe(true);
  });

  it("saves a line that just fits", async () => {
    h.quote.mockResolvedValue({ ok: true, data: { id: "q1" } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines({
      ...item("1", "9999999999.99", "0"),
      categoryCode: "Z",
    });
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.quote).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
  });

  it("shows the same total for several small lines as it saves", async () => {
    h.quote.mockResolvedValue({ ok: true, data: { id: "q1" } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    // Two lines of 0.10 at 24%: tax 0.048 rounded once is 0.05, so 0.25.
    addLines(item("1", "0.10", "24"), item("1", "0.10", "24"));
    expect(totals()).toBe("0.20|0.05|0.25");
  });
});
