// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

import { InvoiceList } from "@/app/(app)/invoices/invoice-list";

function renderList(initialSearch?: string) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <InvoiceList
        invoices={[]}
        today="2026-12-10"
        initialSearch={initialSearch}
        baseCurrency="EUR"
      />
    </NextIntlClientProvider>,
  );
}

describe("InvoiceList search and the Overdue chip", () => {
  it("carries the typed search to the overdue page", () => {
    renderList();
    fireEvent.change(
      screen.getByPlaceholderText(en.invoices.searchPlaceholder),
      {
        target: { value: "Acme & Co" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Overdue" }));
    expect(push).toHaveBeenLastCalledWith(
      "/invoices?filter=overdue&q=Acme%20%26%20Co",
    );
  });

  it("leaves the URL bare when the search is empty", () => {
    renderList();
    fireEvent.click(screen.getByRole("button", { name: "Overdue" }));
    expect(push).toHaveBeenLastCalledWith("/invoices?filter=overdue");
  });

  it("starts with the search from the URL", () => {
    renderList("Acme");
    const input = screen.getByPlaceholderText(
      en.invoices.searchPlaceholder,
    ) as HTMLInputElement;
    expect(input.value).toBe("Acme");
  });
});
