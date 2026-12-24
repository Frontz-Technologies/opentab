import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ rows: [] as unknown[][] }));

vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {};
  for (const step of ["from", "where", "orderBy", "limit"]) {
    chain[step] = () => chain;
  }
  chain.then = (resolve: (rows: unknown[]) => unknown) =>
    resolve(h.rows.shift() ?? []);
  return { db: { select: () => chain } };
});
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    role: "owner",
    user: { id: "u1" },
    org: { id: "o1", defaultCurrency: "EUR", countryCode: "GR" },
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock("@/app/(app)/expenses/[id]/expense-actions", () => ({
  ExpenseActions: () => null,
}));
vi.mock("@/app/(app)/expenses/[id]/expense-attachments", () => ({
  ExpenseAttachments: () => null,
}));
vi.mock("@/app/(app)/expenses/[id]/save-supplier-banner", () => ({
  SaveSupplierBanner: () => null,
}));
vi.mock("@/app/(app)/expenses/[id]/expense-pdf-status", () => ({
  ExpensePdfStatus: () => null,
}));

import { NumberFormatProvider } from "@/components/providers/number-format-provider";
import ExpensePage from "@/app/(app)/expenses/[id]/page";
import { ProductList } from "@/app/(app)/products/product-list";

const ID = "6f0c1a52-1b0e-4c53-9f3e-3b1f5b7d2a10";

describe("expense detail page amounts", () => {
  it("shows lines, quantity, rate and totals in the number format", async () => {
    h.rows = [
      [
        {
          id: ID,
          expenseNumber: "E-1",
          source: "manual",
          expenseDate: "2026-01-10",
          currencyCode: "USD",
          exchangeRate: "1.000000",
          subtotal: "2469.00",
          taxAmount: "592.56",
          total: "3061.56",
          categoryId: null,
          contactId: null,
          contactName: "Shop",
        },
      ],
      [
        {
          id: "l1",
          name: "Parts",
          description: null,
          quantity: "1.5000",
          unitPrice: "1234.50",
          taxRate: "24.00",
          lineTotal: "2469.00",
        },
      ],
      [],
    ];
    const html = renderToStaticMarkup(
      <NumberFormatProvider value="eu">
        {await ExpensePage({ params: Promise.resolve({ id: ID }) })}
      </NumberFormatProvider>,
    );
    expect(html).toContain("$1.234,50");
    expect(html).toContain("$2.469,00");
    expect(html).toContain("$592,56");
    expect(html).toContain("1,5");
    expect(html).toContain("24%");
    expect(html).not.toContain("1.5000");
    expect(html).not.toContain("24.00");
    expect(html).not.toMatch(/>\s*1234\.50\s*</);
  });
});

describe("product list prices", () => {
  it("shows the unit price in the number format", () => {
    const html = renderToStaticMarkup(
      <NumberFormatProvider value="eu">
        <ProductList
          products={
            [
              {
                id: "p1",
                name: "Widget",
                description: null,
                unitPrice: "1234.50",
                unit: "pc",
                taxCategory: "standard",
                active: true,
              },
            ] as never
          }
        />
      </NumberFormatProvider>,
    );
    expect(html).toContain("1.234,50");
    expect(html).not.toContain("1234.50");
  });
});
