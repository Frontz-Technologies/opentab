// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

const { createSaleMock } = vi.hoisted(() => ({ createSaleMock: vi.fn() }));

// The inputs are built in the browser; `sale-form-input.test.ts` covers them.
vi.mock("@/lib/invoicing/client", async (original) => ({
  ...(await original<typeof import("@/lib/invoicing/client")>()),
  toSaleInput: (form: unknown) => form,
  toQuoteInput: (form: unknown) => form,
  toCreditInput: (form: unknown) => form,
}));
vi.mock("@/app/(app)/invoices/sale-form-actions", () => ({
  createInvoice: createSaleMock,
  createIssuedInvoice: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({ getSaleRate: vi.fn() }));
vi.mock("../app/(app)/contacts/actions", () => ({ createContact: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

import { SaleForm } from "@/app/(app)/invoices/new/sale-form";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
(
  Element.prototype as unknown as { scrollIntoView: () => void }
).scrollIntoView = () => {};

beforeEach(() => {
  localStorage.setItem("receiptAutofillPreference", "always");
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const category = {
  id: "11111111-1111-4111-8111-111111111111",
  groupCode: "other",
  code: "X",
  name: "Other",
};
const contact = {
  id: "11111111-1111-4111-8111-111111111111",
  displayName: "Acme Ltd",
  email: null,
  vatNumber: null,
  defaultCurrency: null,
  defaultPaymentTerms: null,
};
const intl = (ui: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    {ui}
  </NextIntlClientProvider>
);

type Row = { name: string; quantity: string; unitPrice: string; rate: string };
const big: Row = {
  name: "Work",
  quantity: "2",
  unitPrice: "5000000000.00",
  rate: "0",
};
const half = (name: string): Row => ({
  name,
  quantity: "1",
  unitPrice: "6000000000.00",
  rate: "0",
});
const small: Row = {
  name: "Fits",
  quantity: "1",
  unitPrice: "10.00",
  rate: "0",
};

const click = (name: string | RegExp) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

/** The page asks for the message at the line: every amount field of the line points at it. */
function expectNamedAtLine(row: number) {
  const qty = screen.getAllByLabelText("Qty")[row];
  const price = screen.getAllByLabelText("Unit price")[row];
  const message = document.getElementById(
    qty.getAttribute("aria-describedby") as string,
  );
  expect(message?.textContent).toBe(en.lineItems.amount);
  expect(qty.getAttribute("aria-invalid")).toBe("true");
  expect(price.getAttribute("aria-describedby")).toBe(message?.id);
  expect(document.activeElement).toBe(qty);
  expect(screen.queryByText(en.lineItems.total)).toBeNull();
}

function expectNamedAtTotal() {
  const message = screen.getByText(en.lineItems.total);
  expect(message.getAttribute("role")).toBe("alert");
  expect(document.activeElement).toBe(message);
  expect(screen.queryByText(en.lineItems.amount)).toBeNull();
  for (const q of screen.getAllByLabelText("Qty"))
    expect(q.getAttribute("aria-invalid")).toBeNull();
}

/** A sale line at a normal rate: at 0% a sale also asks for the reason. */
const taxed = (row: Row): Row => ({ ...row, rate: "24" });

async function fillInvoice(rows: Row[], inclusive = false) {
  render(
    intl(
      <SaleForm
        contacts={[contact] as never}
        products={[]}
        baseCurrency="EUR"
        defaultTaxRate="24"
        today="2026-03-10"
      />,
    ),
  );
  await act(async () => fireEvent.click(screen.getByRole("combobox")));
  await act(async () =>
    fireEvent.click(await screen.findByRole("option", { name: "Acme Ltd" })),
  );
  for (const [i, r] of rows.entries()) {
    await click("Add item");
    fireEvent.change(screen.getAllByPlaceholderText("Item")[i], {
      target: { value: r.name },
    });
    fireEvent.change(screen.getAllByLabelText("Qty")[i], {
      target: { value: r.quantity },
    });
    fireEvent.change(screen.getAllByLabelText("Unit price")[i], {
      target: { value: r.unitPrice },
    });
    fireEvent.change(screen.getAllByLabelText("Tax %")[i], {
      target: { value: r.rate },
    });
  }
  if (inclusive)
    await act(async () =>
      fireEvent.click(document.getElementById("usesInclusiveTax") as Element),
    );
  await click(/^Save/);
}

describe("new invoice: an amount that does not fit is named before saving", () => {
  it("reads a price with VAT included as the line total", async () => {
    createSaleMock.mockResolvedValue({ ok: true, data: { id: "i1" } });
    await fillInvoice(
      [{ ...small, unitPrice: "9999999999.99", rate: "24" }],
      true,
    );
    expect(createSaleMock).toHaveBeenCalledTimes(1);
  });

  it("names the line whose total is too large, and focuses it", async () => {
    await fillInvoice([taxed(small), taxed(big)]);
    expect(createSaleMock).not.toHaveBeenCalled();
    expectNamedAtLine(1);
  });

  it("names a missing reason and a too large line, and focuses the first on the page", async () => {
    await fillInvoice([small, taxed(big)]);
    expect(createSaleMock).not.toHaveBeenCalled();
    expect(
      screen.getByText(en.vatExemption.required.replace("{line}", "1")),
    ).toBeTruthy();
    expect(screen.getByText(en.lineItems.amount)).toBeTruthy();
    expect(
      screen.getAllByLabelText("Qty")[1].getAttribute("aria-invalid"),
    ).toBe("true");
    expect(document.activeElement).toBe(
      screen.getByLabelText(`${en.vatExemption.label} 1`),
    );
  });

  it("names the total when only the sum is too large", async () => {
    await fillInvoice([taxed(half("A")), taxed(half("B"))]);
    expect(createSaleMock).not.toHaveBeenCalled();
    expectNamedAtTotal();
  });

  it("names the total when only the tax added to the sum is too large", async () => {
    const row = (name: string): Row => ({
      name,
      quantity: "1",
      unitPrice: "4900000000.00",
      rate: "100",
    });
    await fillInvoice([row("A"), row("B")]);
    expect(createSaleMock).not.toHaveBeenCalled();
    expectNamedAtTotal();
  });

  it("saves a line that fits", async () => {
    createSaleMock.mockResolvedValue({ ok: true, data: { id: "i1" } });
    // With 24% VAT this is 9,999,999,999.96.
    await fillInvoice([taxed({ ...small, unitPrice: "8064516129.00" })]);
    expect(createSaleMock).toHaveBeenCalledTimes(1);
  });
});

describe("the messages", () => {
  it.each([
    ["en", en],
    ["el", el],
    ["es", es],
  ])("%s words the line and the total", (_l, m) => {
    expect(m.lineItems.amount).toMatch(/9[.,]999[.,]999[.,]999[.,]99/);
    expect(m.lineItems.total).toMatch(/9[.,]999[.,]999[.,]999[.,]99/);
  });
});
