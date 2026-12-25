// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { SaleList } from "@/app/(app)/invoices/sale-list";
import type { SaleRow } from "@/lib/invoicing/sale-row";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
afterEach(() => {
  cleanup();
  push.mockReset();
});

const row = (over: Partial<SaleRow>): SaleRow => ({
  id: "r1",
  number: "A-1",
  name: "Acme Ltd",
  issueDate: "2026-11-01",
  dueDate: "2026-11-30",
  total: "124.00",
  openBalance: "124.00",
  currencyCode: "EUR",
  exchangeRate: "1.000000",
  state: "sent",
  external: false,
  ...over,
});

function renderList(rows: SaleRow[], over = {}) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value="eu">
        <SaleList
          rows={rows}
          today="2026-12-10"
          baseCurrency="EUR"
          chip="all"
          q=""
          canWrite
          showMyData={false}
          copyById={{}}
          {...over}
        />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );
}

describe("SaleList", () => {
  it("shows the number, the name and the word of the state", () => {
    renderList([
      row({ id: "a", number: "A-1", state: "paid", openBalance: "0.00" }),
      row({
        id: "b",
        number: null,
        name: "Beta",
        state: "draft",
        dueDate: null,
      }),
    ]);
    expect(screen.getAllByText("A-1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Paid").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Draft").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Beta").length).toBeGreaterThan(0);
  });

  it("calls an unpaid invoice past its due date overdue, and one due today not", () => {
    renderList([
      row({ id: "a", number: "LATE", dueDate: "2026-12-09" }),
      row({ id: "b", number: "TODAY", dueDate: "2026-12-10" }),
      row({
        id: "c",
        number: "FULL",
        dueDate: "2026-12-09",
        state: "paid",
        openBalance: "0.00",
      }),
    ]);
    expect(screen.getAllByText("Overdue")).toHaveLength(3); // the chip, and the badge of one row on desktop and on mobile
  });

  it("offers the chips all, draft, open, paid and overdue, not sent", () => {
    renderList([row({})]);
    for (const l of ["All", "Draft", "Open", "Paid", "Overdue"]) {
      expect(
        screen.getByText(l, { selector: "button *, button" }),
      ).toBeTruthy();
    }
    expect(
      screen.queryByText("Sent", { selector: "button *, button" }),
    ).toBeNull();
  });

  it("opens the page of a chip and keeps the search text", () => {
    renderList([row({})], { q: "acme" });
    fireEvent.click(screen.getByText("Open", { selector: "button *, button" }));
    expect(push).toHaveBeenCalledWith("/invoices?status=open&q=acme");
  });

  it("searches the whole list on Enter", () => {
    renderList([row({})]);
    const input = screen.getByPlaceholderText(en.invoices.searchPlaceholder);
    fireEvent.change(input, { target: { value: "beta" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(push).toHaveBeenCalledWith("/invoices?q=beta");
  });

  it("links a row to its page and marks a copy from the tax authority", () => {
    renderList([row({ id: "abc" })], {
      showMyData: true,
      copyById: { abc: "confirmed" },
    });
    expect(
      screen.getAllByRole("link", { name: "A-1" })[0].getAttribute("href"),
    ).toBe("/invoices/abc");
    expect(screen.getByLabelText(en.invoices.mydataConfirmed)).toBeTruthy();
  });

  it("says a stated copy is not checked, never confirmed", () => {
    renderList([row({ id: "abc" })], {
      showMyData: true,
      copyById: { abc: "stated" },
    });
    expect(screen.getByLabelText(en.invoices.mydataStated)).toBeTruthy();
    expect(screen.queryByLabelText(en.invoices.mydataConfirmed)).toBeNull();
  });

  it("shows the empty state with a new-invoice link only to a writer", () => {
    renderList([], { canWrite: true });
    expect(screen.getByText(en.invoices.noInvoices)).toBeTruthy();
    expect(screen.getByRole("link", { name: /New Invoice/ })).toBeTruthy();
    cleanup();
    renderList([], { canWrite: false });
    expect(screen.queryByRole("link", { name: /New Invoice/ })).toBeNull();
  });

  it("says nothing matches when a filter leaves no row", () => {
    renderList([], { chip: "paid" });
    expect(screen.getByText(en.invoices.noResultsMatch)).toBeTruthy();
  });
});
