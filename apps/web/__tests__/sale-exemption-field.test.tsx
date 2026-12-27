// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    onValueChange: (v: string) => void;
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <select
      aria-label="exemption"
      value={value ?? ""}
      disabled={disabled}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: ({
    children,
    ...rest
  }: {
    children: ReactNode;
  } & Record<string, unknown>) => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

import { SaleExemptionField } from "@/app/(app)/invoices/new/sale-exemption-field";

const ve = en.vatExemption;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the exemption field of the sale form", () => {
  function field(
    overrides: Partial<Parameters<typeof SaleExemptionField>[0]> = {},
    onChange = vi.fn(),
  ) {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleExemptionField
          id="l1"
          line={1}
          value={{ reason: "", text: "" }}
          locked={false}
          attempted={false}
          onChange={onChange}
          {...overrides}
        />
      </NextIntlClientProvider>,
    );
    return onChange;
  }

  it("stays quiet before an attempt: no alert, no invalid mark, no text box", () => {
    field();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByLabelText(`${ve.label} 1`).getAttribute("aria-invalid"),
    ).toBeNull();
    expect(screen.queryByLabelText(ve.text)).toBeNull();
    expect(screen.queryByLabelText(ve.textOptional)).toBeNull();
  });

  it("alerts on the select once attempted with no reason", () => {
    field({ line: 3, attempted: true });
    expect(screen.getByRole("alert").textContent).toBe(
      ve.required.replace("{line}", "3"),
    );
    const trigger = screen.getByLabelText(`${ve.label} 3`);
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    expect(trigger.getAttribute("aria-describedby")).toBe("l1-exemption-error");
  });

  it("lists the reasons in order, own last", () => {
    field();
    const select = screen.getByLabelText("exemption") as HTMLSelectElement;
    expect(select.options.length - 1).toBe(11);
    expect(select.options[1].text).toBe(ve.reason.reverseCharge);
    expect(select.options[select.options.length - 1].text).toBe(ve.reason.own);
  });

  it("reports the chosen reason, filling the small business text", () => {
    const onChange = field();
    fireEvent.change(screen.getByLabelText("exemption"), {
      target: { value: "exportGoods" },
    });
    expect(onChange).toHaveBeenCalledWith({
      reason: "exportGoods",
      text: "",
    });
    fireEvent.change(screen.getByLabelText("exemption"), {
      target: { value: "smallBusiness" },
    });
    expect(onChange).toHaveBeenCalledWith({
      reason: "smallBusiness",
      text: ve.smallBusinessText,
    });
  });

  it("locks the select and passes typed text through", () => {
    const onChange = field({
      locked: true,
      value: { reason: "reverseCharge", text: "" },
    });
    expect(
      (screen.getByLabelText("exemption") as HTMLSelectElement).disabled,
    ).toBe(true);
    const box = screen.getByLabelText(ve.textOptional);
    fireEvent.change(box, { target: { value: "Article 44" } });
    expect(onChange).toHaveBeenCalledWith({
      reason: "reverseCharge",
      text: "Article 44",
    });
  });

  it("alerts on the text box when own needs one", () => {
    field({
      attempted: true,
      value: { reason: "own", text: "  " },
    });
    expect(screen.getByRole("alert").textContent).toBe(
      ve.requiredText.replace("{line}", "1"),
    );
    expect(screen.getByLabelText(ve.text).getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(
      screen.getByLabelText(`${ve.label} 1`).getAttribute("aria-invalid"),
    ).toBeNull();
  });

  it("is quiet when the own text is there", () => {
    field({
      attempted: true,
      value: { reason: "own", text: "Άρθρο 22" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
