// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

// A supplier credit note keeps its lines: the edit page offers no way to
// enter line items.

const { SavedAmounts } =
  await import("../app/(app)/expenses/[id]/edit/saved-amounts");

function renderAmounts(readOnly: boolean) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SavedAmounts
        subtotal="-806.45"
        tax="-193.55"
        total="-1000.00"
        currencyCode="EUR"
        readOnly={readOnly}
        onEnterItems={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
}

describe("SavedAmounts", () => {
  it("offers no line items for a supplier credit note", () => {
    renderAmounts(true);
    expect(screen.queryByText(en.expenses.enterLineItems)).toBeNull();
    expect(screen.queryByText(en.expenses.savedAmountsHint)).toBeNull();
    expect(screen.getByTestId("saved-amounts")).toBeTruthy();
  });

  it("still offers them for an imported expense without lines", () => {
    renderAmounts(false);
    expect(screen.getByText(en.expenses.enterLineItems)).toBeTruthy();
  });
});
