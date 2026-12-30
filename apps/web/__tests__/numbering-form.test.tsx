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
    children,
  }: {
    value?: string;
    onValueChange: (v: string) => void;
    children: ReactNode;
  }) => (
    <select
      aria-label="digitCount"
      value={value ?? ""}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

vi.mock("../app/(app)/settings/numbering/actions", () => ({
  updateInvoiceNumbering: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { NumberingForm } from "../app/(app)/settings/numbering/numbering-form";

// Stored INV-, the next issue would get 58, the series counter is 1.
const initial = {
  prefix: "INV-",
  digitCount: 4,
  includeYear: false,
  pattern: null,
  nextNumber: 58,
  storedCounter: 1,
  year: 2026,
};

const preview = () => screen.getByTestId("numbering-preview").textContent;
const prefixInput = () => screen.getByDisplayValue("INV-");
const yearBox = () => screen.getByRole("checkbox");

function form() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberingForm initial={initial} />
    </NextIntlClientProvider>,
  );
}

afterEach(cleanup);

describe("the numbering form preview", () => {
  it("shows the stored-format counter while the format is unchanged", () => {
    form();
    expect(preview()).toBe("INV-0058");
  });

  it("shows the series counter while a different prefix is typed, and back", () => {
    form();
    const input = prefixInput();
    fireEvent.change(input, { target: { value: "A-" } });
    expect(preview()).toBe("A-0001");
    fireEvent.change(input, { target: { value: "INV-" } });
    expect(preview()).toBe("INV-0058");
  });

  it("keeps the stored-format counter when only the digit count changes", () => {
    form();
    fireEvent.change(screen.getByLabelText("digitCount"), {
      target: { value: "5" },
    });
    expect(preview()).toBe("INV-00058");
  });

  it("shows the series counter when the year switch leaves the stored format", () => {
    form();
    fireEvent.click(yearBox());
    expect(preview()).toBe("INV-2026-0001");
  });
});
