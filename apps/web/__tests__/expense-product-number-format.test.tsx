import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

import { NumberFormatProvider } from "@/components/providers/number-format-provider";
import { ProductList } from "@/app/(app)/products/product-list";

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
                unitCode: "C62",
                categoryCode: "S",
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
