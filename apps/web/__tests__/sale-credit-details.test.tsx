// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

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

vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange: (v: string) => void;
    children: ReactNode;
  }) => (
    <select
      aria-label="reason"
      value={value ?? ""}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

import { NumberFormatProvider } from "@/components/providers/number-format-provider";
import {
  SaleCreditDetails,
  type CreditInvoice,
} from "@/app/(app)/credit-notes/new/sale-credit-details";

const invoice = (over: Partial<CreditInvoice> = {}): CreditInvoice => ({
  id: "inv1",
  number: "INV-2026-001",
  contactId: "c1",
  clientName: "Acme",
  currencyCode: "EUR",
  exchangeRate: "1",
  pricesIncludeTax: false,
  total: "248.00",
  credited: "62.00",
  left: "186.00",
  foreign: false,
  ...over,
});

function renderCard(
  props: Partial<React.ComponentProps<typeof SaleCreditDetails>> = {},
  numberFormat: "us" | "eu" = "us",
) {
  const h = {
    onIssueDate: vi.fn(),
    onReason: vi.fn(),
    onReasonNote: vi.fn(),
  };
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value={numberFormat}>
        <SaleCreditDetails
          invoice={invoice()}
          issueDate="2026-12-01"
          reason="return"
          reasonNote=""
          attempted={false}
          {...h}
          {...props}
        />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );
  return h;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the fixed values of the credited invoice", () => {
  it("shows the number as a link, the client, and the three amounts", () => {
    renderCard();
    const link = screen.getByRole("link", { name: "INV-2026-001" });
    expect(link.getAttribute("href")).toBe("/invoices/inv1");
    expect(screen.getByText("Acme")).toBeTruthy();
    expect(screen.getByText("€248.00")).toBeTruthy();
    expect(screen.getByText("€62.00")).toBeTruthy();
    expect(screen.getByText("€186.00")).toBeTruthy();
    expect(screen.getByText(en.creditNotes.invoiceTotal)).toBeTruthy();
    expect(screen.getByText(en.creditNotes.alreadyCredited)).toBeTruthy();
    expect(screen.getByText(en.creditNotes.leftToCredit)).toBeTruthy();
  });

  it("hides the exchange rate when the invoice is not foreign", () => {
    renderCard();
    expect(screen.queryByText(en.creditNotes.invoiceRate)).toBeNull();
  });

  it("shows the exchange rate when the invoice is foreign", () => {
    renderCard({ invoice: invoice({ foreign: true, exchangeRate: "0.92" }) });
    expect(screen.getByText(en.creditNotes.invoiceRate)).toBeTruthy();
    expect(screen.getByText("0.92")).toBeTruthy();
  });

  it("shows the exchange rate in the person's language", () => {
    renderCard(
      { invoice: invoice({ foreign: true, exchangeRate: "0.92" }) },
      "eu",
    );
    expect(screen.getByText("0,92")).toBeTruthy();
  });

  it("keeps up to eight decimals of the exchange rate", () => {
    renderCard({
      invoice: invoice({ foreign: true, exchangeRate: "0.91874500" }),
    });
    expect(screen.getByText("0.918745")).toBeTruthy();
  });

  it("shows eight decimals of the exchange rate in eu separators", () => {
    renderCard(
      { invoice: invoice({ foreign: true, exchangeRate: "0.91874500" }) },
      "eu",
    );
    expect(screen.getByText("0,918745")).toBeTruthy();
  });
});

describe("the fields call back", () => {
  it("typing the note calls onReasonNote", () => {
    const h = renderCard();
    fireEvent.change(screen.getByLabelText(en.creditNotes.reasonNote), {
      target: { value: "broken item" },
    });
    expect(h.onReasonNote).toHaveBeenCalledWith("broken item");
  });

  it("choosing a reason calls onReason", () => {
    const h = renderCard();
    fireEvent.change(screen.getByLabelText("reason"), {
      target: { value: "discount" },
    });
    expect(h.onReason).toHaveBeenCalledWith("discount");
  });
});

describe("the issue date error", () => {
  it("shows the required text when empty and attempted", () => {
    renderCard({ issueDate: "", attempted: true });
    expect(screen.getByText(en.invoices.issueDateRequired)).toBeTruthy();
  });

  it("stays quiet before the first attempt", () => {
    renderCard({ issueDate: "", attempted: false });
    expect(screen.queryByText(en.invoices.issueDateRequired)).toBeNull();
  });
});
