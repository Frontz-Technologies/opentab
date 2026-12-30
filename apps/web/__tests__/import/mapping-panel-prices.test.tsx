// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";

import { MappingPanel } from "@/components/import/mapping-panel";

afterEach(cleanup);

function renderPanel(props: {
  pending?: boolean;
  mapping?: Record<string, string | null>;
  pricesIncludeTax?: { checked: boolean; onChange: (v: boolean) => void };
}) {
  const { pending = false, mapping = {}, ...rest } = props;
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MappingPanel
        headers={["Number"]}
        fields={[{ name: "invoiceNumber", required: true }]}
        mapping={mapping}
        onChange={() => {}}
        showAutoCreateContact={false}
        autoCreateContact={false}
        onAutoCreateContactChange={() => {}}
        onContinue={() => {}}
        pending={pending}
        {...rest}
      />
    </NextIntlClientProvider>,
  );
}

describe("MappingPanel prices toggle", () => {
  it("is absent when the prop is not given", () => {
    renderPanel({});
    expect(screen.queryByText("Prices in the file include VAT")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("calls onChange when the switch is toggled", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderPanel({ pricesIncludeTax: { checked: false, onChange } });
    expect(screen.getByText("Prices in the file include VAT")).toBeTruthy();
    await user.click(screen.getByRole("switch"));
    expect(onChange.mock.calls[0]?.[0]).toBe(true);
  });
});

describe("MappingPanel pending", () => {
  it("disables Continue while pending", () => {
    renderPanel({
      pending: true,
      mapping: { Number: "invoiceNumber" },
    });
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("enables Continue when not pending and the required field is mapped", () => {
    renderPanel({ mapping: { Number: "invoiceNumber" } });
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      false,
    );
  });
});
