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

describe("LineItemsBuilder wrong fields", () => {
  const item = (id: string) => ({
    id,
    productId: "",
    sortOrder: 0,
    name: "Widget",
    description: "",
    quantity: "",
    unitPrice: "",
    unit: "",
    taxCategory: "standard",
    taxRate: "",
    taxAmount: "0.00",
    lineTotal: "0.00",
  });
  const ui = (signal: number) =>
    wrap(
      <LineItemsBuilder
        items={[item("a"), item("b")]}
        onChange={() => {}}
        products={[] as never[]}
        defaultTaxRate="24"
        usesInclusiveTax={false}
        lineErrors={{
          rows: [undefined, ["quantity", "unitPrice", "taxRate"]],
          total: false,
        }}
        focusSignal={signal}
      />,
    );

  it("names each wrong field at its line, tied to the field", () => {
    render(ui(0));
    for (const [label, text] of [
      ["Qty", /quantity/i],
      ["Unit price", /price/i],
      ["Tax %", /VAT rate/i],
    ] as const) {
      const input = screen.getAllByLabelText(label)[1];
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const id = input.getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      expect(document.getElementById(id as string)?.textContent).toMatch(text);
    }
    expect(
      screen.getAllByLabelText("Qty")[0].getAttribute("aria-invalid"),
    ).toBe(null);
  });

  it("moves the focus to the first wrong field when the signal changes", () => {
    const { rerender } = render(ui(0));
    expect(document.activeElement).toBe(document.body);
    rerender(ui(1));
    expect(document.activeElement).toBe(screen.getAllByLabelText("Qty")[1]);
  });
});

describe("LineItemsBuilder row buttons", () => {
  const item = (id: string, order: number) => ({
    id,
    productId: "",
    sortOrder: order,
    name: `Widget ${id}`,
    description: "",
    quantity: "1",
    unitPrice: "1",
    unit: "",
    taxCategory: "standard",
    taxRate: "24",
    taxAmount: "0.24",
    lineTotal: "1.24",
  });
  const render2 = () =>
    render(
      wrap(
        <LineItemsBuilder
          items={[item("a", 0), item("b", 1)]}
          onChange={() => {}}
          products={[] as never[]}
          defaultTaxRate="24"
          usesInclusiveTax={false}
        />,
      ),
    );

  it("names move up, move down and remove with the line number", () => {
    render2();
    expect(screen.getByRole("button", { name: "Move line 2 up" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Move line 1 down" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove line 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove line 2" })).toBeTruthy();
  });

  it("aligns the fields of a row at the top on a wide screen", () => {
    const { container } = render2();
    const row = container
      .querySelector('input[aria-label="Qty"]')
      ?.closest<HTMLElement>("div.grid");
    expect(row?.className).toContain("md:items-start");
    expect(row?.className).not.toMatch(/(^|\s)items-center/);
  });
});
