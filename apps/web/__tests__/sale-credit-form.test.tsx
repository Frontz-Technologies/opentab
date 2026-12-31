// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { creditFormStart } from "@/lib/invoicing/credit-form";
import type { CreditInvoice } from "@/app/(app)/credit-notes/new/sale-credit-details";

const h = vi.hoisted(() => ({
  lines: [] as unknown[],
  draft: vi.fn(),
  publish: vi.fn(),
  push: vi.fn(),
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
  createCreditNote: h.draft,
  createIssuedCreditNote: h.publish,
}));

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

vi.mock("@/components/invoicing/line-items-builder", async (original) => {
  const { Fragment } = await import("react");
  return {
    ...(await original<
      typeof import("@/components/invoicing/line-items-builder")
    >()),
    LineItemsBuilder: ({
      items,
      onChange,
      footerTotals,
      renderRowExtra,
      lineErrors,
    }: {
      items: Array<{
        id: string;
        unit: string;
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
            <p data-testid="unit">{item.unit}</p>
            {renderRowExtra?.(item as never, i)}
          </Fragment>
        ))}
      </>
    ),
  };
});

vi.mock("@/components/ui/select", async () => {
  const { Children } = await import("react");
  return {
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
    }) => {
      // the exemption select carries its aria-label on the trigger
      const trigger = Children.toArray(children).find(
        (c) =>
          typeof c === "object" &&
          c !== null &&
          "props" in c &&
          "aria-label" in (c as { props: Record<string, unknown> }).props,
      ) as { props: Record<string, unknown> } | undefined;
      return (
        <select
          aria-label={trigger?.props["aria-label"] as string | undefined}
          value={value ?? ""}
          disabled={disabled}
          onChange={(e) => onValueChange(e.target.value)}
        >
          <option value="" />
          {children}
        </select>
      );
    },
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
    SelectItem: ({
      value,
      children,
    }: {
      value: string;
      children: ReactNode;
    }) => <option value={value}>{children}</option>,
  };
});

import { SaleCreditForm } from "@/app/(app)/credit-notes/new/sale-credit-form";

// one line of the source invoice, as the server read it
const invLine = (
  over: {
    id?: string;
    categoryCode?: string;
    rate?: string | null;
    exemptionReasonCode?: string | null;
    exemptionReasonText?: string | null;
    unitCode?: string | null;
    quantity?: string;
    unitPrice?: string;
  } = {},
) => ({
  id: over.id ?? "l1",
  name: "Work",
  description: null,
  productId: null,
  unitCode: over.unitCode ?? null,
  quantity: over.quantity ?? "2",
  unitPrice: over.unitPrice ?? "100.00",
  taxes: [
    {
      taxType: "vat",
      categoryCode: over.categoryCode ?? "S",
      rate: over.rate ?? "24",
      exemptionReasonCode: over.exemptionReasonCode ?? null,
      exemptionReasonText: over.exemptionReasonText ?? null,
    },
  ],
});

const creditInvoice = (over: Partial<CreditInvoice> = {}) =>
  ({
    id: "00000000-0000-4000-8000-0000000000a1",
    number: "INV-2026-001",
    contactId: "00000000-0000-4000-8000-0000000000c1",
    clientName: "Acme",
    currencyCode: "EUR",
    exchangeRate: "1",
    pricesIncludeTax: false,
    total: "248.00",
    credited: "0.00",
    left: "248.00",
    foreign: false,
    ...over,
  }) satisfies CreditInvoice;

// a form row as the builder holds it after the start
const row = (over: Record<string, string> = {}, id = "l1") => ({
  id,
  productId: "",
  sortOrder: 0,
  name: "Work",
  description: "",
  quantity: "2",
  unitPrice: "100",
  unit: "",
  taxCategory: "standard",
  taxRate: "24",
  taxAmount: "0",
  lineTotal: "0",
  ...over,
});

function renderForm(
  lines: ReturnType<typeof invLine>[] = [invLine()],
  over: Partial<CreditInvoice> = {},
) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleCreditForm
        baseCurrency="EUR"
        invoice={creditInvoice(over)}
        start={creditFormStart({ lines })}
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

const draftBtn = () => screen.getByRole("button", { name: "Save draft" });

const publishBtn = () => screen.getByRole("button", { name: "Publish" });

const alerts = () =>
  screen.getAllByRole("alert").map((el) => el.textContent ?? "");

const sentLines = (call = 0) =>
  (h.publish.mock.calls[call][0] as { lines: Array<Record<string, unknown>> })
    .lines;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.lines = [];
});

describe("the copy of the invoice", () => {
  it("publishes the copy unchanged, without client, currency or rate keys", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const arg = h.publish.mock.calls[0][0] as Record<string, unknown>;
    expect(arg.invoiceId).toBe("00000000-0000-4000-8000-0000000000a1");
    expect(arg.reason).toBe("return");
    const lines = sentLines();
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity).toBe("2");
    // creditFormStart drops trailing zeros
    expect(lines[0].unitPrice).toBe("100");
    expect("contactId" in arg).toBe(false);
    expect("currencyCode" in arg).toBe(false);
    expect("exchangeRate" in arg).toBe(false);
    expect("pricesIncludeTax" in arg).toBe(false);
    expect(h.draft).not.toHaveBeenCalled();
  });

  it("sends the quantity the user typed", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    addLines(row({ quantity: "0.5" }));
    expect(totals()).toBe("50.00|12.00|62.00");
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(sentLines()[0].quantity).toBe("0.5");
  });

  it("shows the new total in the footer when the price changes", () => {
    renderForm();
    addLines(row({ unitPrice: "10.00" }));
    expect(totals()).toBe("20.00|4.80|24.80");
  });
});

describe("the cap of the invoice", () => {
  it("refuses the unchanged copy over the cap, and accepts a smaller one", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm([invLine()], { left: "186.00" });
    expect(
      alerts().some((text) =>
        text.includes("Only €186,00 more can be credited from this invoice."),
      ),
    ).toBe(true);
    fireEvent.click(draftBtn());
    fireEvent.click(publishBtn());
    expect(h.draft).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
    addLines(row({ quantity: "1.5" }));
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(sentLines()[0].quantity).toBe("1.5");
  });

  it("names the cap when one line of two still exceeds it", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm([invLine()], { left: "12.43" });
    const a = row({ quantity: "1", unitPrice: "10.03" });
    const b = row({ quantity: "1", unitPrice: "10.03" }, "l2");
    addLines(a, b);
    addLines(a);
    fireEvent.click(publishBtn());
    expect(h.publish).not.toHaveBeenCalled();
    expect(
      alerts().some((text) =>
        text.includes("Only €12,43 more can be credited from this invoice."),
      ),
    ).toBe(true);
    addLines(row({ quantity: "1", unitPrice: "10.02" }));
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
  });

  it("focuses the cap text when a save over the cap is refused", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm([invLine()], { left: "186.00" });
    fireEvent.click(publishBtn());
    await vi.waitFor(
      () =>
        expect(document.activeElement?.textContent).toBe(
          "Only €186,00 more can be credited from this invoice.",
        ),
      { timeout: 5_000 },
    );
    expect(h.publish).not.toHaveBeenCalled();
  });
});

describe("the price basis of the invoice", () => {
  it("locks the toggle on the invoice's basis", () => {
    renderForm([invLine()], { pricesIncludeTax: true });
    const toggle = screen.getByRole("checkbox", {
      name: "Prices include VAT",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("the reasons of the 0% lines", () => {
  it("keeps the stored reasons in what is sent", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm(
      [
        invLine({
          id: "g",
          categoryCode: "G",
          rate: "0",
          exemptionReasonCode: "VATEX-EU-G",
          quantity: "1",
          unitPrice: "10.00",
        }),
        invLine({
          id: "e",
          categoryCode: "E",
          rate: "0",
          exemptionReasonText: "Άρθρο 22",
          quantity: "1",
          unitPrice: "10.00",
        }),
      ],
      { left: "100.00" },
    );
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    const lines = sentLines();
    expect(lines[0].exemptionReasonCode).toBe("VATEX-EU-G");
    expect(lines[1].exemptionReasonText).toBe("Άρθρο 22");
    expect(lines[1].exemptionReasonCode).toBeNull();
  });

  it("refuses a draft and a publish with a cleared reason", async () => {
    h.draft.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm([
      invLine({
        id: "g",
        categoryCode: "G",
        rate: "0",
        quantity: "1",
        unitPrice: "10.00",
      }),
    ]);
    fireEvent.click(publishBtn());
    expect(h.publish).not.toHaveBeenCalled();
    expect(
      screen.getByText(en.vatExemption.required.replace("{line}", "1")),
    ).toBeTruthy();
    fireEvent.click(draftBtn());
    expect(h.draft).not.toHaveBeenCalled();
  });
});

describe("the unit of a line", () => {
  it("sends the stored unit code while the unit still reads its word", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm([invLine({ unitCode: "MON" })]);
    expect(screen.getByTestId("unit").textContent).toBe("month");
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(sentLines()[0].unitCode).toBe("MON");
    await vi.waitFor(() => expect(publishBtn().textContent).toBe("Publish"), {
      timeout: 5_000,
    });
    addLines(row({ unit: "year" }));
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(2), {
      timeout: 5_000,
    });
    expect("unitCode" in sentLines(1)[0]).toBe(false);
  });
});

describe("saving", () => {
  it("sends the same attemptId on two publishes", async () => {
    h.publish.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    renderForm();
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    await vi.waitFor(() => expect(publishBtn().textContent).toBe("Publish"), {
      timeout: 5_000,
    });
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(2), {
      timeout: 5_000,
    });
    const first = h.publish.mock.calls[0][0] as Record<string, unknown>;
    const second = h.publish.mock.calls[1][0] as Record<string, unknown>;
    expect(second.attemptId).toBe(first.attemptId);
  });

  it("shows the item hint as an error when the last line is removed", () => {
    renderForm();
    addLines();
    fireEvent.click(publishBtn());
    const hint = screen.getByText(en.invoices.itemRequired);
    expect(hint.getAttribute("role")).toBe("alert");
    expect(h.draft).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
  });

  it("after a kept publish, shows only the notice when the page reloads with a smaller left", async () => {
    const kept = {
      ok: true,
      replayed: true,
      data: { id: "cn1", status: "issued", replayed: true },
    };
    h.publish.mockResolvedValue(kept);
    const start = creditFormStart({ lines: [invLine()] });
    const { rerender } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleCreditForm
          baseCurrency="EUR"
          invoice={creditInvoice()}
          start={start}
          today="2026-12-01"
        />
      </NextIntlClientProvider>,
    );
    fireEvent.click(publishBtn());
    await vi.waitFor(() => expect(h.publish).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    await vi.waitFor(
      () =>
        expect(alerts().some((text) => text.includes("already issued"))).toBe(
          true,
        ),
      { timeout: 5_000 },
    );
    // The page reloads with the new, smaller left; the typed values stay.
    rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleCreditForm
          baseCurrency="EUR"
          invoice={creditInvoice({ left: "62.00" })}
          start={start}
          today="2026-12-01"
        />
      </NextIntlClientProvider>,
    );
    // The copy now exceeds the cap, but nothing is marked after the success.
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toContain("already issued");
    expect(
      screen.getByRole("link", { name: "Open the credit note" }),
    ).toBeTruthy();
    fireEvent.click(publishBtn());
    expect(h.publish).toHaveBeenCalledTimes(1);
  });

  it("shows the credit note's notes help in the notes box", () => {
    renderForm();
    expect(
      screen.getByPlaceholderText("Visible on the credit note PDF"),
    ).toBeTruthy();
  });
});
