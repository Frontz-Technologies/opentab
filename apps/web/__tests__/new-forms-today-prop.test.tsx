// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("../app/(app)/invoices/sale-form-actions", () => ({
  createQuote: vi.fn(),
}));
vi.mock("../app/(app)/invoices/sale-actions", () => ({ getSaleRate: vi.fn() }));
vi.mock("../app/(app)/contacts/actions", () => ({ createContact: vi.fn() }));

import { QuoteForm } from "../app/(app)/quotes/new/quote-form";

const props = {
  contacts: [],
  products: [],
  baseCurrency: "EUR",
  defaultTaxRate: "24",
  today: "2027-01-01",
};

// Browser clock is still on 31 Dec UTC; the server says it is 1 Jan.
describe("the quote form starts on the server's today", () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T22:30:00Z"));
  });
  afterAll(() => vi.useRealTimers());

  const issueDateValue = () =>
    document.querySelector<HTMLInputElement>('input[name="issueDate"]')?.value;

  it("quote form", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QuoteForm {...props} />
      </NextIntlClientProvider>,
    );
    expect(issueDateValue()).toBe("2027-01-01");
  });
});
