// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import { InvoiceList } from "@/app/(app)/invoices/invoice-list";

function renderList(overdueOnly: boolean) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <InvoiceList
        invoices={[]}
        today="2026-12-10"
        overdueOnly={overdueOnly}
        baseCurrency="EUR"
      />
    </NextIntlClientProvider>,
  );
}

describe("InvoiceList with no rows", () => {
  it("says nothing matches when the overdue filter finds nothing", () => {
    renderList(true);
    expect(screen.getByText(en.invoices.noResultsMatch)).toBeTruthy();
    expect(screen.queryByText(en.invoices.noInvoices)).toBeNull();
  });

  it("invites the first invoice when there are none at all", () => {
    renderList(false);
    expect(screen.getByText(en.invoices.noInvoices)).toBeTruthy();
  });
});
