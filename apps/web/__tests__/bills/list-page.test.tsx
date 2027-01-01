// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import { NumberFormatProvider } from "../../components/providers/number-format-provider";
import type { BillRow } from "@/app/(app)/expenses/bill-list";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/app/(app)/expenses/expense-fixes", () => ({
  ExpenseFixes: ({ kinds }: { kinds: string[] }) => (
    <span data-testid="fix">{kinds.join(",")}</span>
  ),
}));
const { BillList } = await import("@/app/(app)/expenses/bill-list");

afterEach(() => {
  cleanup();
  push.mockReset();
});

const row = ({
  total = "124.00",
  ...over
}: Partial<BillRow> & { total?: string } = {}): BillRow =>
  ({
    id: "r1",
    kind: "bill",
    number: "INV-7",
    contactName: "Acme",
    counterpartyName: null,
    issueDate: "2026-12-14",
    totals: { payableTotal: total },
    currencyCode: "EUR",
    exchangeRate: "1.00000000",
    categoryName: "Rent",
    status: "booked",
    paymentState: "unpaid",
    openBalance: "124.00",
    needs: [],
    paidByFile: false,
    ...over,
  }) as BillRow;

const list = (rows: BillRow[], over = {}) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value="eu">
        <BillList
          rows={rows}
          params={{ chip: "all", q: "", page: 1 }}
          baseCurrency="EUR"
          canWrite
          {...over}
        />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );

describe("the expense list", () => {
  it("shows the supplier, their number, the state and a link", () => {
    list([row()]);
    expect(screen.getAllByText("Acme")).toHaveLength(2);
    expect(screen.getByText("INV-7")).toBeTruthy();
    expect(screen.getAllByText("Unpaid").length).toBeGreaterThan(1);
    expect(screen.queryByTestId("open-balance")).toBeNull();
  });

  it("shows a supplier credit with a minus and a part payment with what is open", () => {
    list([
      row({
        id: "c",
        kind: "supplier_credit",
        total: "62.00",
        paymentState: null,
        openBalance: null,
      }),
      row({ id: "p", paymentState: "partly_paid", openBalance: "74.00" }),
    ]);
    const rows = screen.getAllByTestId("expense-row");
    expect(rows[0].textContent).toMatch(/[-−]\s?€?\s?62,00|[-−]62,00/);
    expect(rows[1].textContent).toContain("74,00");
  });

  it("offers on a needs list only the fixes the row has", () => {
    list([row({ needs: ["receipt", "vat"] })], {
      params: { chip: "all", needs: "any", q: "", page: 1 },
      categories: [],
    });
    expect(screen.getAllByTestId("fix")[0].textContent).toBe("receipt,vat");
  });

  it("searches on the server and keeps the chip", () => {
    list([row()], { params: { chip: "paid", q: "", page: 3 } });
    const input = screen.getByPlaceholderText(en.expenses.searchPlaceholder);
    fireEvent.change(input, { target: { value: " rent " } });
    fireEvent.submit(input.closest("form")!);
    expect(push).toHaveBeenCalledWith("/expenses?status=paid&q=rent");
  });

  it("says nothing is there, or nothing matches", () => {
    list([]);
    expect(screen.getByText(en.expenses.noExpenses)).toBeTruthy();
    cleanup();
    list([], { params: { chip: "void", q: "", page: 1 } });
    expect(screen.getByText(en.expenses.noResultsMatch)).toBeTruthy();
  });
});
