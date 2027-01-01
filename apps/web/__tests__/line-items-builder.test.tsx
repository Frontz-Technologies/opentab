// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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
        unitCode: "",
        categoryCode: "S" as const,
        taxRate: "24",
        taxAmount: "2.40",
        lineTotal: "12.40",
      },
    ],
    onChange: () => {},
    products: [] as never[],
    defaultTaxRate: "24",
    usesInclusiveTax: false,
    currencyCode: "EUR",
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
    unitCode: "",
    categoryCode: "S" as const,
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
          currencyCode="EUR"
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
    unitCode: "",
    categoryCode: "S" as const,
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
        currencyCode="EUR"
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
    unitCode: "",
    categoryCode: "S" as const,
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
          currencyCode="EUR"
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

describe("LineItemsBuilder renderRowExtra", () => {
  const item = (id: string) => ({
    id,
    productId: "",
    sortOrder: 0,
    name: "Widget",
    description: "",
    quantity: "1",
    unitPrice: "1",
    unitCode: "",
    categoryCode: "S" as const,
    taxRate: "24",
    taxAmount: "0.24",
    lineTotal: "1.24",
  });
  const items = [item("a"), item("b")];
  const renderWith = (
    renderRowExtra?: (item: { id: string }, index: number) => React.ReactNode,
  ) =>
    render(
      wrap(
        <LineItemsBuilder
          items={items}
          onChange={() => {}}
          products={[] as never[]}
          defaultTaxRate="24"
          usesInclusiveTax={false}
          currencyCode="EUR"
          renderRowExtra={renderRowExtra}
        />,
      ),
    );

  it("renders each extra at the end of its row", () => {
    const spy = vi.fn((item: { id: string }, index: number) => (
      <p data-testid={`extra-${item.id}`}>{index}</p>
    ));
    renderWith(spy);
    expect(screen.getByTestId("extra-a").textContent).toBe("0");
    expect(screen.getByTestId("extra-b").textContent).toBe("1");
    expect(spy).toHaveBeenCalledWith(items[0], 0);
    expect(spy).toHaveBeenCalledWith(items[1], 1);
    for (const [id, label] of [
      ["extra-a", "Remove line 1"],
      ["extra-b", "Remove line 2"],
    ] as const) {
      const extra = screen.getByTestId(id);
      expect(extra.parentElement?.lastElementChild).toBe(extra);
      expect(
        extra.parentElement?.contains(
          screen.getByRole("button", { name: label }),
        ),
      ).toBe(true);
    }
  });

  it("adds no children to the row without a prop returning an element", () => {
    const { unmount } = renderWith();
    const gridOf = () =>
      screen.getByLabelText("Remove line 1").parentElement?.parentElement
        ?.children.length;
    const without = gridOf();
    unmount();
    const { unmount: unmountNull } = renderWith(() => null);
    expect(gridOf()).toBe(without);
    unmountNull();
    renderWith(() => <p />);
    expect(gridOf()).toBe((without ?? 0) + 1);
  });
});

describe("LineItemsBuilder price error", () => {
  const price = (priceDecimals?: 2 | 6) => {
    render(
      wrap(
        <LineItemsBuilder
          items={[
            {
              id: "p",
              productId: "",
              sortOrder: 0,
              name: "Widget",
              description: "",
              quantity: "1",
              unitPrice: "1.1234567",
              unitCode: "",
              categoryCode: "S" as const,
              taxRate: "24",
              taxAmount: "0.00",
              lineTotal: "0.00",
            },
          ]}
          onChange={() => {}}
          products={[] as never[]}
          defaultTaxRate="24"
          usesInclusiveTax={false}
          currencyCode="EUR"
          priceDecimals={priceDecimals}
          lineErrors={{ rows: [["unitPrice"]], total: false }}
          recalcOnMount={false}
        />,
      ),
    );
  };

  it.each([
    ["a sale", undefined, "up to 2 decimals"],
    ["a supplier's line", 6 as const, "up to 6 decimals"],
  ])("says what %s takes", (_, decimals, text) => {
    price(decimals);
    expect(document.body.textContent).toContain(text);
    cleanup();
  });
});

describe("LineItemsBuilder row amounts", () => {
  const row = (id: string, unitPrice: string) => ({
    id,
    productId: "",
    sortOrder: 0,
    name: "Widget",
    description: "",
    quantity: "1",
    unitPrice,
    unitCode: "",
    categoryCode: "S" as const,
    taxRate: "21",
    taxAmount: "0.00",
    lineTotal: "0.00",
  });
  const builder = (
    items: ReturnType<typeof row>[],
    onChange: (items: unknown) => void,
    currencyCode: string,
  ) =>
    wrap(
      <LineItemsBuilder
        items={items}
        onChange={onChange}
        defaultTaxRate="21"
        usesInclusiveTax={false}
        currencyCode={currencyCode}
        recalcOnMount={false}
      />,
    );

  it("computes the rows again when the currency changes, adding up to the footer", () => {
    cleanup();
    const items = [row("1", "42.50"), row("2", "42.50"), row("3", "42.50")];
    const onChange = vi.fn();
    const view = render(builder(items, onChange, "EUR"));
    expect(onChange).not.toHaveBeenCalled();
    view.rerender(builder(items, onChange, "USD"));
    const rows = onChange.mock.lastCall![0] as ReturnType<typeof row>[];
    // 127.50 x 21% = 26.78 in all, not 3 x 8.93.
    expect(rows.map((r) => r.taxAmount).sort()).toEqual([
      "8.92",
      "8.93",
      "8.93",
    ]);
    onChange.mockClear();
    view.rerender(builder([row("1", "10.50")], onChange, "JPY"));
    expect(onChange.mock.lastCall![0][0]).toMatchObject({
      taxAmount: "2.00",
      lineTotal: "13.00",
    });
  });
});
