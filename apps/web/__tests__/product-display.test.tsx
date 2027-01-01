// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { ProductList } from "@/app/(app)/products/product-list";
import { LineItemsBuilder } from "@/components/invoicing/line-items-builder";
import { formatMoney } from "@/lib/currency";

afterEach(cleanup);

const product = {
  id: "p1",
  name: "Call",
  description: null,
  unitPrice: "0.001234",
  unitCode: "HUR",
  categoryCode: "S",
  rate: "13.0000",
  active: true,
} as never;

const show = (node: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      {node}
    </NextIntlClientProvider>,
  );

describe("a product price with 6 decimals", () => {
  it("shows whole in the list, with the rate", () => {
    show(<ProductList products={[product]} />);
    expect(screen.getByText("0,001234")).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Taxable 13%" })).toBeTruthy();
  });

  it("shows whole in the catalogue picker", () => {
    show(
      <LineItemsBuilder
        items={[]}
        onChange={() => {}}
        products={[product]}
        defaultTaxRate="24"
        usesInclusiveTax={false}
        currencyCode="EUR"
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Add from catalogue/i }),
    );
    expect(screen.getByText("0,001234 / Hour")).toBeTruthy();
  });

  it("keeps its decimals as money, which an amount does not", () => {
    const options = { numberFormat: "us" } as const;
    expect(formatMoney(0.001234, "EUR", { ...options, unitPrice: true })).toBe(
      "€0.001234",
    );
    expect(formatMoney(0.001234, "EUR", options)).toBe("€0.00");
  });
});
