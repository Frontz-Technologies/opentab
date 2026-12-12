// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("../app/(app)/invoices/actions", () => ({ createInvoice: vi.fn() }));
vi.mock("../app/(app)/quotes/actions", () => ({ createQuote: vi.fn() }));
vi.mock("../app/(app)/contacts/actions", () => ({ createContact: vi.fn() }));

import { InvoiceForm } from "../app/(app)/invoices/new/invoice-form";
import { QuoteForm } from "../app/(app)/quotes/new/quote-form";

const props = {
  contacts: [],
  products: [],
  defaultCurrency: "EUR",
  defaultTaxRate: "24",
  today: "2027-01-01",
};

// Browser clock is still on 31 Dec UTC; the server says it is 1 Jan.
describe("new invoice and quote forms start on the server's today", () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T22:30:00Z"));
  });
  afterAll(() => vi.useRealTimers());

  const issueDateValue = () =>
    document.querySelector<HTMLInputElement>('input[name="issueDate"]')?.value;

  it("invoice form", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <InvoiceForm {...props} />
      </NextIntlClientProvider>,
    );
    expect(issueDateValue()).toBe("2027-01-01");
  });

  it("quote form", () => {
    cleanup();
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QuoteForm {...props} />
      </NextIntlClientProvider>,
    );
    expect(issueDateValue()).toBe("2027-01-01");
  });
});
