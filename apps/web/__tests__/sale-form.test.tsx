// @vitest-environment jsdom
import type { ReactNode } from "react";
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

// The inputs are built in the browser; `sale-form-input.test.ts` covers them.
vi.mock("@/lib/invoicing/client", async (original) => ({
  ...(await original<typeof import("@/lib/invoicing/client")>()),
  toSaleInput: (form: unknown) => form,
  toQuoteInput: (form: unknown) => form,
  toCreditInput: (form: unknown) => form,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/app/(app)/invoices/sale-form-actions", () => ({
  createInvoice: h.draft,
  createIssuedInvoice: h.publish,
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
      renderRowExtra,
      lineErrors,
    }: {
      items: Array<{
        id: string;
        taxCategory: string;
        taxAmount: string;
        lineTotal: string;
      }>;
      onChange: (items: unknown[]) => void;
      footerTotals?: { subtotal: number; tax: number; total: number };
      renderRowExtra?: (item: never, index: number) => ReactNode;
      lineErrors?: { rows: Array<string[] | undefined> } | null;
    }) => (
      <>
        <button onClick={() => onChange(h.lines)}>add lines</button>
        <p data-testid="line-errors">
          {JSON.stringify(lineErrors?.rows ?? null)}
        </p>
        <output data-testid="totals">
          {footerTotals
            ? `${footerTotals.subtotal.toFixed(2)}|${footerTotals.tax.toFixed(2)}|${footerTotals.total.toFixed(2)}`
            : ""}
        </output>
        {items.map((item, i) => (
          <Fragment key={i}>
            <p data-testid="line">{`${item.taxAmount}|${item.lineTotal}`}</p>
            {renderRowExtra?.(item as never, i)}
          </Fragment>
        ))}
      </>
    ),
  };
});

vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    onValueChange: (v: string) => void;
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <select
      aria-label="exemption"
      value={value ?? ""}
      disabled={disabled}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: ({
    children,
    ...rest
  }: {
    children: ReactNode;
  } & Record<string, unknown>) => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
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
    defaultCurrency: null,
    defaultPaymentTerms: null,
  },
  {
    id: "00000000-0000-4000-8000-0000000000c3",
    displayName: "Gamma",
    defaultCurrency: "USD",
    defaultPaymentTerms: null,
  },
  {
    id: "00000000-0000-4000-8000-0000000000c4",
    displayName: "Delta",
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
  h.rate.mockResolvedValue({ ok: true, data: { rate: "0.92000000" } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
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

const ready = () => {
  renderForm();
  fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
  addLines(item("2", "50.00", "24"));
};

const draftBtn = () => screen.getByRole("button", { name: "Save draft" });

const publishBtn = () => screen.getByRole("button", { name: "Publish" });

const alerts = () =>
  screen.getAllByRole("alert").map((el) => el.textContent ?? "");

const UUID = /^[0-9a-f-]{36}$/;

describe("the exchange rate", () => {
  it("looks up the rate for the chosen currency and the issue date", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText("currency"), {
      target: { value: "USD" },
    });
    await vi.waitFor(
      () =>
        expect(
          (
            screen.getByLabelText(
              "Exchange rate (1 USD in EUR)",
            ) as HTMLInputElement
          ).value,
        ).toBe("0.92000000"),
      { timeout: 5_000 },
    );
    expect(h.rate).toHaveBeenCalledWith({
      currency: "USD",
      date: "2026-12-01",
    });
  });

  it("refuses to publish when the lookup fails", async () => {
    h.rate.mockResolvedValue({ ok: false, key: "x" });
    ready();
    fireEvent.change(screen.getByLabelText("currency"), {
      target: { value: "USD" },
    });
    await vi.waitFor(() => expect(h.rate).toHaveBeenCalled(), {
      timeout: 5_000,
    });
    fireEvent.click(publishBtn());
    expect(h.publish).not.toHaveBeenCalled();
    await vi.waitFor(
      () =>
        expect(alerts()).toContain(
          "There is no exchange rate for this date. Pick another date or try again later.",
        ),
      { timeout: 5_000 },
    );
  });

  it("sends the rate the user typed", async () => {
    ready();
    fireEvent.change(screen.getByLabelText("currency"), {
      target: { value: "USD" },
    });
    await vi.waitFor(
      () =>
        expect(
          (
            screen.getByLabelText(
              "Exchange rate (1 USD in EUR)",
            ) as HTMLInputElement
          ).value,
        ).toBe("0.92000000"),
      { timeout: 5_000 },
    );
    fireEvent.change(screen.getByLabelText("Exchange rate (1 USD in EUR)"), {
      target: { value: "0.95" },
    });
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(h.publish).toHaveBeenCalledWith(
      expect.objectContaining({ currencyCode: "USD", exchangeRate: "0.95" }),
    );
  });

  it("keeps the rate when the client has the currency that is already chosen", async () => {
    h.rate.mockResolvedValue({ ok: true, data: { rate: "0.92" } });
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    fireEvent.change(screen.getByLabelText("currency"), {
      target: { value: "USD" },
    });
    const rateInput = () =>
      screen.getByLabelText("Exchange rate (1 USD in EUR)") as HTMLInputElement;
    await vi.waitFor(() => expect(rateInput().value).toBe("0.92"), {
      timeout: 5_000,
    });
    fireEvent.click(screen.getByRole("button", { name: "pick Gamma" }));
    expect(rateInput().value).toBe("0.92");
    addLines(item("1", "10.00", "24"));
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(h.draft.mock.calls[0][0]).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92",
    });
  });

  it("two clients with the same foreign currency", async () => {
    h.rate.mockResolvedValue({ ok: true, data: { rate: "0.92" } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Gamma" }));
    await vi.waitFor(
      () =>
        expect(
          (
            screen.getByLabelText(
              "Exchange rate (1 USD in EUR)",
            ) as HTMLInputElement
          ).value,
        ).toBe("0.92"),
      { timeout: 5_000 },
    );
    fireEvent.click(screen.getByRole("button", { name: "pick Delta" }));
    expect(
      (
        screen.getByLabelText(
          "Exchange rate (1 USD in EUR)",
        ) as HTMLInputElement
      ).value,
    ).toBe("0.92");
  });

  it("does not send a rate in the base currency", async () => {
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    ready();
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const arg = h.draft.mock.calls[0][0] as Record<string, unknown>;
    expect("exchangeRate" in arg).toBe(false);
  });
});

describe("the reason for a line at 0% VAT", () => {
  it("has no field for a line at 24% or at no rate, and one for 0% and 0.00%", () => {
    renderForm();
    addLines(item("1", "10.00", "24", "a"), item("1", "10.00", "", "b"));
    expect(screen.queryAllByLabelText("exemption").length).toBe(0);
    addLines(item("1", "10.00", "0", "a"));
    expect(screen.queryAllByLabelText("exemption").length).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
    addLines(item("1", "10.00", "0.00", "a"));
    expect(screen.queryAllByLabelText("exemption").length).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the choice when the line comes back to 0%", () => {
    renderForm();
    addLines(item("1", "10.00", "0", "a"));
    fireEvent.change(screen.getByLabelText("exemption"), {
      target: { value: "exportGoods" },
    });
    addLines(item("1", "10.00", "24", "a"));
    expect(screen.queryAllByLabelText("exemption").length).toBe(0);
    addLines(item("1", "10.00", "0", "a"));
    expect(
      (screen.getByLabelText("exemption") as HTMLSelectElement).value,
    ).toBe("exportGoods");
  });

  it("refuses a draft without a reason at that line's field, and saves a zero rated line without one", async () => {
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("2", "50.00", "0", "a"));
    fireEvent.click(draftBtn());
    expect(h.draft).not.toHaveBeenCalled();
    expect(
      screen.getByText(en.vatExemption.required.replace("{line}", "1")),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByLabelText(`${en.vatExemption.label} 1`),
    );
    expect(alerts()).toContain(en.lineItems.fixHighlighted);

    addLines({ ...item("2", "50.00", "0", "a"), taxCategory: "zero_rated" });
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
  });

  it("keeps the totals when a reason is chosen", () => {
    renderForm();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Prices include VAT" }),
    );
    addLines(item("2", "50.00", "0", "a"), item("1", "124.00", "24", "b"));
    expect(totals()).toBe("200.00|24.00|224.00");
    fireEvent.change(screen.getByLabelText("exemption"), {
      target: { value: "exportGoods" },
    });
    expect(totals()).toBe("200.00|24.00|224.00");
  });

  it("sends the codes of the chosen reasons and forgets a removed line's choice", async () => {
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    const a = item("1", "10.00", "0", "a");
    const c = item("1", "10.00", "24", "c");
    addLines(a, item("1", "10.00", "0", "b"), c);
    const selects = screen.getAllByLabelText("exemption");
    fireEvent.change(selects[0], { target: { value: "reverseCharge" } });
    fireEvent.change(selects[1], { target: { value: "exportGoods" } });
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const first = (
      h.draft.mock.calls[0][0] as { lines: Array<Record<string, unknown>> }
    ).lines;
    expect(first[0].exemptionReasonCode).toBe("VATEX-EU-AE");
    expect(first[1].exemptionReasonCode).toBe("VATEX-EU-G");
    expect("exemptionReasonCode" in first[2]).toBe(false);
    await vi.waitFor(() => expect(draftBtn().textContent).toBe("Save draft"), {
      timeout: 5_000,
    });
    addLines(a, c);
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(2), {
      timeout: 5_000,
    });
    const second = (
      h.draft.mock.calls[1][0] as { lines: Array<Record<string, unknown>> }
    ).lines;
    expect(second.length).toBe(2);
    expect(second[0].exemptionReasonCode).toBe("VATEX-EU-AE");
  });
});

describe("publishing a line at 0% VAT needs its reason", () => {
  it("blocks the publish and the draft, names line 2 and focuses it", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(
      item("1", "10.00", "24", "a"),
      item("1", "10.00", "0", "b"),
      item("1", "10.00", "24", "c"),
    );
    const required2 = en.vatExemption.required.replace("{line}", "2");
    fireEvent.click(publishBtn());
    expect(h.publish).not.toHaveBeenCalled();
    expect(screen.getByText(required2)).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByLabelText(`${en.vatExemption.label} 2`),
    );
    expect(alerts()).toContain(en.lineItems.fixHighlighted);
    fireEvent.click(draftBtn());
    expect(h.draft).not.toHaveBeenCalled();
    expect(screen.getByText(required2)).toBeTruthy();
  });

  it("publishes once the reason is chosen, sending its code", async () => {
    h.publish.mockResolvedValue({ ok: true, data: { id: "inv1" } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(
      item("1", "10.00", "24", "a"),
      item("1", "10.00", "0", "b"),
      item("1", "10.00", "24", "c"),
    );
    const required2 = en.vatExemption.required.replace("{line}", "2");
    fireEvent.click(publishBtn());
    expect(h.publish).not.toHaveBeenCalled();
    fireEvent.change(screen.getAllByLabelText("exemption")[0], {
      target: { value: "exportGoods" },
    });
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const arg = h.publish.mock.calls[0][0] as {
      attemptId: string;
      lines: Array<Record<string, unknown>>;
    };
    expect(arg.attemptId).toEqual(expect.any(String));
    expect(arg.lines[1].exemptionReasonCode).toBe("VATEX-EU-G");
    expect(screen.queryByText(required2)).toBeNull();
  });

  it("asks for the own text and publishes with it when typed", async () => {
    h.publish.mockResolvedValue({ ok: true, data: { id: "inv1" } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("1", "10.00", "24", "a"), item("1", "10.00", "0", "b"));
    fireEvent.change(screen.getAllByLabelText("exemption")[0], {
      target: { value: "own" },
    });
    fireEvent.click(publishBtn());
    expect(h.publish).not.toHaveBeenCalled();
    expect(
      screen.getByText(en.vatExemption.requiredText.replace("{line}", "2")),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText(`${en.vatExemption.text} 2`), {
      target: { value: "Άρθρο 22" },
    });
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const lines = (
      h.publish.mock.calls[0][0] as {
        lines: Array<Record<string, unknown>>;
      }
    ).lines;
    expect(lines[1].exemptionReasonText).toBe("Άρθρο 22");
    expect(lines[1].exemptionReasonCode).toBeNull();
  });

  it("shows the reason error while an empty quantity still blocks the draft", () => {
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("1", "10.00", "0", "a"), item("", "10.00", "24", "b"));
    const required1 = en.vatExemption.required.replace("{line}", "1");
    fireEvent.click(publishBtn());
    expect(h.publish).not.toHaveBeenCalled();
    expect(screen.getByText(required1)).toBeTruthy();
    const rows = JSON.parse(
      screen.getByTestId("line-errors").textContent ?? "null",
    ) as unknown[];
    expect(rows[1]).toContain("quantity");
    fireEvent.click(draftBtn());
    expect(h.draft).not.toHaveBeenCalled();
    expect(screen.getByText(required1)).toBeTruthy();
  });

  it("a moved line keeps its reason", async () => {
    h.publish.mockResolvedValue({ ok: true, data: { id: "inv1" } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    const a = item("1", "10.00", "0", "a");
    const b = item("1", "10.00", "0", "b");
    addLines(a, b);
    const selects = screen.getAllByLabelText("exemption");
    fireEvent.change(selects[0], { target: { value: "exportGoods" } });
    fireEvent.change(selects[1], { target: { value: "own" } });
    fireEvent.change(screen.getByLabelText(`${en.vatExemption.text} 2`), {
      target: { value: "Άρθρο 22" },
    });
    h.lines = [b, a];
    fireEvent.click(screen.getByRole("button", { name: "add lines" }));
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const lines = (
      h.publish.mock.calls[0][0] as {
        lines: Array<Record<string, unknown>>;
      }
    ).lines;
    expect(lines[0].exemptionReasonText).toBe("Άρθρο 22");
    expect(lines[0].exemptionReasonCode).toBeNull();
    expect(lines[1].exemptionReasonCode).toBe("VATEX-EU-G");
  });

  it("publishes a reverse charge line without any choice, its select disabled", async () => {
    h.publish.mockResolvedValue({ ok: true, data: { id: "inv1" } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines({
      ...item("1", "10.00", "0", "r"),
      taxCategory: "reverse_charge",
    });
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const lines = (
      h.publish.mock.calls[0][0] as {
        lines: Array<Record<string, unknown>>;
      }
    ).lines;
    expect(lines[0].exemptionReasonCode).toBe("VATEX-EU-AE");
    expect(
      (screen.getAllByLabelText("exemption")[0] as HTMLSelectElement).disabled,
    ).toBe(true);
  });
});

describe("saving", () => {
  it("a draft sends the form's values and opens the invoice", async () => {
    h.draft.mockResolvedValue({ ok: true, data: { id: "inv1" } });
    ready();
    fireEvent.click(draftBtn());
    await vi.waitFor(
      () => expect(h.push).toHaveBeenCalledWith("/invoices/inv1"),
      { timeout: 5_000 },
    );
    const arg = h.draft.mock.calls[0][0] as Record<string, unknown>;
    expect(arg.contactId).toBe("00000000-0000-4000-8000-0000000000c1");
    expect(arg.issueDate).toBe("2026-12-01");
    expect(arg.currencyCode).toBe("EUR");
    expect(arg.pricesIncludeTax).toBe(false);
    expect(arg.attemptId).toMatch(UUID);
    expect(arg.lines).toEqual([
      {
        productId: null,
        name: "Work",
        description: null,
        quantity: "2",
        unitPrice: "50.00",
        unit: null,
        taxCategory: "standard",
        taxRate: "24",
      },
    ]);
    expect("dueDate" in arg).toBe(false);
    expect(h.publish).not.toHaveBeenCalled();
  });

  it("sends the due date the user typed", async () => {
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    ready();
    fireEvent.change(screen.getByRole("textbox", { name: "Due date" }), {
      target: { value: "2026-12-15" },
    });
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect((h.draft.mock.calls[0][0] as Record<string, unknown>).dueDate).toBe(
      "2026-12-15",
    );
  });

  it("sends a cleared due date as null", async () => {
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    ready();
    fireEvent.change(screen.getByRole("textbox", { name: "Due date" }), {
      target: { value: "" },
    });
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(
      (h.draft.mock.calls[0][0] as Record<string, unknown>).dueDate,
    ).toBeNull();
  });

  it("sends the same key on every save", async () => {
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    ready();
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    await vi.waitFor(() => expect(draftBtn().textContent).toBe("Save draft"), {
      timeout: 5_000,
    });
    const notes = screen.getAllByPlaceholderText(en.invoices.notesHelp)[0];
    fireEvent.change(notes, { target: { value: "Changed" } });
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const draftArg = h.draft.mock.calls[0][0] as Record<string, unknown>;
    const publishArg = h.publish.mock.calls[0][0] as Record<string, unknown>;
    expect(publishArg.attemptId).toBe(draftArg.attemptId);
    expect(publishArg.notes).not.toBe(draftArg.notes);
    expect(publishArg.notes).toBe("Changed");
  });

  it("a double click sends once", async () => {
    h.draft.mockReturnValue(new Promise(() => {}));
    ready();
    const btn = draftBtn();
    fireEvent.click(btn);
    fireEvent.click(btn);
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(btn.textContent).toBe("Saving...");
  });

  it("names the refused line", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_input",
        message: "",
        issues: [
          { path: "reason", message: "exemption_reason_required" },
          { path: "line", message: "2" },
        ],
      },
    });
    ready();
    fireEvent.click(publishBtn());
    await vi.waitFor(
      () =>
        expect(alerts()).toContain(
          "Line 2: A line without VAT needs its exemption reason before the document is issued.",
        ),
      { timeout: 5_000 },
    );
  });

  it("shows the notice on a repeated publish and does not leave the form", async () => {
    h.publish.mockResolvedValue({
      ok: true,
      data: { id: "inv1", status: "issued", replayed: true },
    });
    ready();
    fireEvent.click(publishBtn());
    await vi.waitFor(
      () =>
        expect(
          alerts().some((text) =>
            text.includes(
              "This invoice was already issued with what you saved first.",
            ),
          ),
        ).toBe(true),
      { timeout: 5_000 },
    );
    expect(
      (
        screen.getByRole("link", {
          name: "Open the invoice",
        }) as HTMLAnchorElement
      ).getAttribute("href"),
    ).toBe("/invoices/inv1");
    expect(h.push).not.toHaveBeenCalled();
  });

  it("shows a lost answer when the save never answers", async () => {
    h.publish.mockRejectedValue(new Error("network"));
    ready();
    fireEvent.click(publishBtn());
    await vi.waitFor(
      () =>
        expect(alerts()).toContain(
          "No answer came back. Press the button again: it will not make a second invoice.",
        ),
      { timeout: 5_000 },
    );
  });

  it("opens without crypto.randomUUID", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.forEach((_, i) => {
          bytes[i] = (i * 61) % 256;
        });
        return bytes;
      },
    });
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("1", "10.00", "24"));
    fireEvent.click(draftBtn());
    await vi.waitFor(() => expect(h.draft).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(
      (h.draft.mock.calls[0][0] as Record<string, unknown>).attemptId,
    ).toMatch(UUID);
  });

  it("sends nothing for a quantity of 0", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    addLines(item("0", "50.00", "24"));
    fireEvent.click(publishBtn());
    expect(h.draft).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
    expect(alerts()).toContain(en.lineItems.fixHighlighted);
  });

  it("sends nothing without a client or without lines", () => {
    renderForm();
    fireEvent.click(publishBtn());
    expect(h.draft).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
    expect(alerts()).toContain("Fill in the fields marked below.");
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.click(publishBtn());
    expect(h.draft).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
  });

  it("keeps the item hint grey until a save was tried", () => {
    renderForm();
    const hint = screen.getByText(en.invoices.itemRequired);
    expect(hint.classList.contains("text-on-surface/50")).toBe(true);
    expect(
      screen
        .queryAllByRole("alert")
        .some((el) => el.textContent === en.invoices.itemRequired),
    ).toBe(false);
  });

  it("shows the item hint as an error after a save without lines", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.click(publishBtn());
    const hint = screen.getByText(en.invoices.itemRequired);
    expect(hint.getAttribute("role")).toBe("alert");
    expect(hint.classList.contains("text-error")).toBe(true);
  });

  it("a save without lines puts the focus on the line hint", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.click(publishBtn());
    expect(document.activeElement?.textContent).toBe(en.invoices.itemRequired);
  });

  it("drops the item hint when a line is added", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "pick Acme" }));
    fireEvent.click(publishBtn());
    addLines(item("1", "50.00", "24"));
    expect(screen.queryByText(en.invoices.itemRequired)).toBeNull();
  });
});

describe("the field names", () => {
  it("names notes, terms and the client field", () => {
    renderForm();
    expect(screen.getByLabelText(en.invoices.notes).tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText(en.invoices.terms).tagName).toBe("TEXTAREA");
    expect(
      screen.getByRole("combobox", { name: en.invoices.client }),
    ).toBeTruthy();
  });
});
