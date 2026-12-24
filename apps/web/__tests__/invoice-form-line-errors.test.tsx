// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { createMock } = vi.hoisted(() => ({ createMock: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("../app/(app)/invoices/actions", () => ({ createInvoice: createMock }));
vi.mock("../app/(app)/contacts/actions", () => ({ createContact: vi.fn() }));

import { InvoiceForm } from "../app/(app)/invoices/new/invoice-form";

(
  Element.prototype as unknown as { scrollIntoView: () => void }
).scrollIntoView = () => {};
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const contact = {
  id: "11111111-1111-4111-8111-111111111111",
  displayName: "Acme Ltd",
  email: null,
  vatNumber: null,
  defaultCurrency: null,
  defaultPaymentTerms: null,
};

describe("new invoice: a refused line is named at the line", () => {
  it("does not save a line with an empty quantity", async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <InvoiceForm
          contacts={[contact] as never}
          products={[]}
          defaultCurrency="EUR"
          defaultTaxRate="24"
          today="2026-03-10"
        />
      </NextIntlClientProvider>,
    );
    await act(async () => fireEvent.click(screen.getByRole("combobox")));
    await act(async () =>
      fireEvent.click(await screen.findByRole("option", { name: "Acme Ltd" })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Add item" })),
    );
    fireEvent.change(screen.getByPlaceholderText("Item"), {
      target: { value: "Paper" },
    });
    fireEvent.change(screen.getByLabelText("Qty"), { target: { value: "" } });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /^Save/ })),
    );

    expect(createMock).not.toHaveBeenCalled();
    const qty = screen.getByLabelText("Qty");
    expect(qty.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(qty);
    expect(screen.getByText(en.lineItems.quantity)).toBeTruthy();
  });
});

async function renderWithOneLine(today: string, line?: { quantity: string }) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <InvoiceForm
        contacts={[contact] as never}
        products={[]}
        defaultCurrency="EUR"
        defaultTaxRate="24"
        today={today}
      />
    </NextIntlClientProvider>,
  );
  await act(async () => fireEvent.click(screen.getByRole("combobox")));
  await act(async () =>
    fireEvent.click(await screen.findByRole("option", { name: "Acme Ltd" })),
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Add item" })),
  );
  fireEvent.change(screen.getByPlaceholderText("Item"), {
    target: { value: "Paper" },
  });
  if (line)
    fireEvent.change(screen.getByLabelText("Qty"), {
      target: { value: line.quantity },
    });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: /^Save/ })),
  );
}

describe("new invoice: a blank issue date is named at the date", () => {
  const dateButton = () =>
    screen.getByRole("button", {
      name: new RegExp(`^${en.invoices.issueDate}`),
    });

  it("names it alone: marked, worded, focused, nothing sent", async () => {
    await renderWithOneLine("");
    expect(createMock).not.toHaveBeenCalled();
    expect(dateButton().getAttribute("aria-invalid")).toBe("true");
    const message = document.getElementById(
      dateButton().getAttribute("aria-describedby") as string,
    );
    expect(message?.textContent).toBe(en.invoices.issueDateRequired);
    expect(document.activeElement).toBe(dateButton());
    expect(screen.queryByText(/"code"|\{/)).toBeNull();
  });

  it("focuses the date before a wrong line", async () => {
    await renderWithOneLine("", { quantity: "" });
    expect(screen.getByLabelText("Qty").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(dateButton().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(dateButton());
  });

  it("does not mark a date that is there", async () => {
    await renderWithOneLine("2026-03-10", { quantity: "" });
    expect(dateButton().getAttribute("aria-invalid")).toBeNull();
  });
});
