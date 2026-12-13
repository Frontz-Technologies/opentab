// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) => (
    <a href={href as string} {...rest}>
      {children as React.ReactNode}
    </a>
  ),
}));
vi.mock("@/components/ui/money-with-base", () => ({
  MoneyWithBase: () => null,
}));
vi.mock("@/app/(app)/expenses/expense-fixes", () => ({
  ExpenseFixes: () => null,
}));

import { ExpenseList } from "@/app/(app)/expenses/expense-list";

function expense(id: string, over: Record<string, unknown>) {
  return {
    id,
    expenseNumber: `EXP-000${id}`,
    expenseDate: "2026-04-25",
    contactName: null,
    description: null,
    supplierInvoiceNumber: null,
    categoryName: null,
    total: "10.00",
    currencyCode: "EUR",
    exchangeRate: "1.000000",
    ...over,
  } as unknown as Parameters<typeof ExpenseList>[0]["expenses"][number];
}

describe("ExpenseList search", () => {
  afterEach(cleanup);

  it("finds an expense by the supplier's invoice number", () => {
    render(
      <ExpenseList
        baseCurrency="EUR"
        expenses={[
          expense("1", {
            contactName: "Alpha Ltd",
            supplierInvoiceNumber: "SUP-2026-77",
          }),
          expense("2", { contactName: "Beta Ltd" }),
        ]}
      />,
    );
    expect(screen.getAllByText("Alpha Ltd").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Beta Ltd").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByPlaceholderText("searchPlaceholder"), {
      target: { value: "sup-2026-77" },
    });

    expect(screen.getAllByText("Alpha Ltd").length).toBeGreaterThan(0);
    expect(screen.queryByText("Beta Ltd")).toBeNull();
  });
});
