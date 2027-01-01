// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { LineItemsBuilder } from "../components/invoicing/line-items-builder";

afterEach(cleanup);

/** Adds a 100.00 catalogue product to an empty list and returns the new line. */
function addProduct(
  categoryCode: string,
  rate: string | null,
  defaultTaxRate = "19",
) {
  const onChange = vi.fn();
  const product = {
    id: "p1",
    name: "Work",
    description: null,
    unitPrice: "100.00",
    unitCode: "HUR",
    active: true,
    categoryCode,
    rate,
  } as never;
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <LineItemsBuilder
        items={[]}
        onChange={onChange}
        products={[product]}
        defaultTaxRate={defaultTaxRate}
        usesInclusiveTax={false}
        currencyCode="EUR"
      />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /Add from catalogue/i }));
  fireEvent.click(screen.getByRole("button", { name: /Work/ }));
  return onChange.mock.calls[0][0][0];
}

describe("LineItemsBuilder catalogue product without VAT", () => {
  it.each(["K", "G", "O"])("%s keeps its category at 0%%", (category) => {
    expect(addProduct(category, null)).toMatchObject({
      categoryCode: category,
      taxRate: "0",
      lineTotal: "100.00",
    });
  });
});

describe("LineItemsBuilder catalogue product without a rate", () => {
  it.each(["E", "Z", "AE"])("%s costs 100.00, not 119.00", (category) => {
    expect(addProduct(category, null)).toMatchObject({
      taxRate: "0",
      taxAmount: "0.00",
      lineTotal: "100.00",
    });
  });

  it("takes the default rate when standard", () => {
    expect(addProduct("S", null)).toMatchObject({
      taxRate: "19",
      lineTotal: "119.00",
    });
  });

  it("stays empty when standard and no rate is known", () => {
    expect(addProduct("S", null, "").taxRate).toBe("");
  });

  it("keeps its own rate", () => {
    expect(addProduct("E", "6.0000").taxRate).toBe("6");
  });
});
