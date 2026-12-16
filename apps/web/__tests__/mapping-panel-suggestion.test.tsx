// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next-intl", () => ({
  useTranslations:
    () => (key: string, values?: Record<string, string | number>) =>
      values?.field ? `${key}:${values.field}` : key,
}));

import { MappingPanel } from "@/components/import/mapping-panel";

function renderPanel(
  mapping: Record<string, string | null>,
  onChange = vi.fn(),
) {
  render(
    <MappingPanel
      headers={["Invoice no", "Total"]}
      fields={[
        { name: "supplierInvoiceNumber", required: false },
        { name: "total", required: true },
      ]}
      mapping={mapping}
      onChange={onChange}
      showAutoCreateContact={false}
      autoCreateContact={false}
      onAutoCreateContactChange={() => {}}
      onContinue={() => {}}
      aiSuggestions={[
        {
          ourField: "supplierInvoiceNumber",
          theirHeader: "Invoice no",
          confidence: 0.7,
          autoApply: false,
        },
      ]}
    />,
  );
  return onChange;
}

describe("MappingPanel suggest-only chip", () => {
  afterEach(cleanup);

  it("names the suggested field and applies it on click", () => {
    const onChange = renderPanel({ "Invoice no": null, Total: "total" });
    const chip = screen.getByRole("button", {
      name: "ai.suggestsField:supplierInvoiceNumber",
    });
    fireEvent.click(chip);
    expect(onChange).toHaveBeenCalledWith({
      "Invoice no": "supplierInvoiceNumber",
      Total: "total",
    });
  });

  it("is gone once the column is mapped to the suggested field", () => {
    renderPanel({ "Invoice no": "supplierInvoiceNumber", Total: "total" });
    expect(screen.queryByText(/^ai\.suggests/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^ai\.suggests/ })).toBeNull();
  });

  it("moves focus to the column's dropdown after applying", () => {
    renderPanel({ "Invoice no": null, Total: "total" });
    fireEvent.click(
      screen.getByRole("button", {
        name: "ai.suggestsField:supplierInvoiceNumber",
      }),
    );
    expect(document.activeElement).toBe(screen.getAllByRole("combobox")[0]);
  });
});
