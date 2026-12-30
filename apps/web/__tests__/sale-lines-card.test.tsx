// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("@/components/invoicing/line-items-builder", () => ({
  LineItemsBuilder: () => null,
}));

import { SaleLinesCard } from "@/app/(app)/invoices/new/sale-lines-card";

const totals = { subtotal: "0", taxAmount: "0", total: "0" };

function renderCard(props: {
  inclusive: boolean;
  onInclusive?: (v: boolean) => void;
}) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleLinesCard
        items={[]}
        onChange={vi.fn()}
        products={[]}
        defaultTaxRate="24"
        inclusive={props.inclusive}
        onInclusive={props.onInclusive}
        currencyCode="EUR"
        totals={totals}
        lineErrors={null}
        attempted={false}
        exemptions={{}}
        onExemption={vi.fn()}
        publishAttempted={false}
      />
    </NextIntlClientProvider>,
  );
}

const checkbox = () =>
  screen.getByRole("checkbox", { name: en.invoices.inclusiveTax });

const isChecked = () => checkbox().getAttribute("aria-checked") === "true";

const isDisabled = () => checkbox().hasAttribute("data-disabled");

afterEach(cleanup);

describe("the prices include tax checkbox", () => {
  it("without onInclusive it is disabled and checked when inclusive is true", () => {
    renderCard({ inclusive: true });
    expect(isDisabled()).toBe(true);
    expect(isChecked()).toBe(true);
  });

  it("without onInclusive it is disabled and unchecked when inclusive is false", () => {
    renderCard({ inclusive: false });
    expect(isDisabled()).toBe(true);
    expect(isChecked()).toBe(false);
  });

  it("with onInclusive it is enabled and a click calls it with true", () => {
    const onInclusive = vi.fn();
    renderCard({ inclusive: false, onInclusive });
    expect(isDisabled()).toBe(false);
    fireEvent.click(checkbox());
    expect(onInclusive).toHaveBeenCalledWith(true);
  });
});
