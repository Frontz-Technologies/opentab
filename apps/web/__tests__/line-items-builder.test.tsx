// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { LineItemsBuilder } from "../components/invoicing/line-items-builder";

const wrap = (ui: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    {ui}
  </NextIntlClientProvider>
);

describe("LineItemsBuilder showDescription", () => {
  const baseProps = {
    items: [
      {
        id: "1",
        productId: "",
        sortOrder: 0,
        name: "Widget",
        description: "Big widget",
        quantity: "1",
        unitPrice: "10",
        unit: "",
        taxCategory: "standard",
        taxRate: "24",
        taxAmount: "2.40",
        lineTotal: "12.40",
      },
    ],
    onChange: () => {},
    products: [] as never[],
    defaultTaxRate: "24",
    usesInclusiveTax: false,
  };

  it("renders the description input by default", () => {
    render(wrap(<LineItemsBuilder {...baseProps} />));
    expect(screen.getByPlaceholderText(/Description/i)).toBeTruthy();
  });

  it("hides the description input when showDescription is false", () => {
    render(wrap(<LineItemsBuilder {...baseProps} showDescription={false} />));
    expect(screen.queryByPlaceholderText(/Description/i)).toBeNull();
  });
});

describe("LineItemsBuilder footer totals", () => {
  const line = (id: string) => ({
    id,
    productId: "",
    sortOrder: 0,
    name: "Widget",
    description: "",
    quantity: "1.5",
    unitPrice: "33.33",
    unit: "",
    taxCategory: "standard",
    taxRate: "24",
    // Saved line: net 50.00 (49.995 rounded), VAT 12.00, total 62.00.
    taxAmount: "12.00",
    lineTotal: "62.00",
  });

  it("shows the saved totals: lines are rounded before they are added", () => {
    render(
      wrap(
        <LineItemsBuilder
          items={[line("1"), line("2"), line("3")]}
          onChange={() => {}}
          products={[] as never[]}
          defaultTaxRate="24"
          usesInclusiveTax={false}
        />,
      ),
    );
    // 3 x 50.00 = 150.00 (not 3 x 49.995 = 149.99), VAT 36.00, total 186.00.
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/150[.,]00/);
    expect(text).toMatch(/186[.,]00/);
    expect(text).not.toMatch(/149[.,]9/);
  });
});
