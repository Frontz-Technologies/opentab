// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({
  made: {
    id: "c9",
    displayName: "New Client",
    defaultCurrency: null,
    defaultPaymentTerms: null,
  },
}));
vi.mock("../app/(app)/invoices/new/sale-contact-dialog", () => ({
  SaleContactDialog: ({
    open,
    onCreated,
  }: {
    open: boolean;
    onCreated: (c: typeof h.made) => void;
  }) => (open ? <button onClick={() => onCreated(h.made)}>made</button> : null),
}));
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
      aria-label="client"
      value={value ?? ""}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="" />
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

import { SaleClientField } from "@/app/(app)/invoices/new/sale-client-field";

const contacts = [
  {
    id: "c1",
    displayName: "Acme",
    defaultCurrency: "USD",
    defaultPaymentTerms: 30,
  },
  {
    id: "c2",
    displayName: "Beta",
    defaultCurrency: null,
    defaultPaymentTerms: null,
  },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the client field of the sale form", () => {
  function field(
    overrides: Partial<Parameters<typeof SaleClientField>[0]> = {},
    onSelect = vi.fn(),
  ) {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleClientField
          contacts={contacts}
          value=""
          onSelect={onSelect}
          {...overrides}
        />
      </NextIntlClientProvider>,
    );
    return onSelect;
  }

  it("lists the clients and reports the chosen one", () => {
    const onSelect = field();
    expect(screen.getByRole("option", { name: "Acme" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Beta" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("client"), {
      target: { value: "c2" },
    });
    expect(onSelect).toHaveBeenCalledWith(contacts[1]);
  });

  it("offers to create one when there are no clients", () => {
    const onSelect = field({ contacts: [] });
    expect(
      screen.getByText("No clients yet. Create one to bill them."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create Contact" }));
    fireEvent.click(screen.getByRole("button", { name: "made" }));
    expect(onSelect).toHaveBeenCalledWith(h.made);
  });

  it("creates a client from the plus button and selects it", () => {
    const onSelect = field();
    fireEvent.click(screen.getByRole("button", { name: "Create Contact" }));
    fireEvent.click(screen.getByRole("button", { name: "made" }));
    expect(screen.getByRole("option", { name: "New Client" })).toBeTruthy();
    expect(onSelect).toHaveBeenCalledWith(h.made);
  });

  it("shows the error as an alert", () => {
    field({ error: "Select a client" });
    expect(screen.getByRole("alert").textContent).toBe("Select a client");
  });
});
