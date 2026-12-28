// @vitest-environment jsdom
import type { ReactNode, Ref } from "react";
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
      aria-label="client"
      value={value ?? ""}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: ({
    children,
    ref,
  }: {
    children: ReactNode;
    ref?: Ref<HTMLButtonElement>;
  }) => (
    <button type="button" ref={ref} data-testid="client-trigger">
      {children}
    </button>
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const h = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/app/(app)/contacts/actions", () => ({ createContact: h.create }));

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
    field({ contacts: [] });
    expect(
      screen.getByText("No clients yet. Create one to bill them."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create Contact" })).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows the error as an alert", () => {
    field({ error: "Select a client" });
    expect(screen.getByRole("alert").textContent).toBe("Select a client");
  });

  it("opens the window from the plus button", async () => {
    field();
    fireEvent.click(screen.getByRole("button", { name: "Create Contact" }));
    expect(await screen.findByLabelText(/Company \/ Name/)).toBeTruthy();
  });

  it("opens the window from the empty list", async () => {
    field({ contacts: [] });
    fireEvent.click(screen.getByRole("button", { name: "Create Contact" }));
    expect(await screen.findByLabelText(/Company \/ Name/)).toBeTruthy();
  });

  it("chooses a created client at once and keeps it in the list", async () => {
    const onSelect = field();
    fireEvent.click(screen.getByRole("button", { name: "Create Contact" }));
    fireEvent.change(screen.getByLabelText(/Company \/ Name/), {
      target: { value: "Gamma" },
    });
    h.create.mockResolvedValue({
      ok: true,
      data: {
        id: "c3",
        displayName: "Gamma",
        defaultCurrency: "EUR",
        defaultPaymentTerms: 14,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalled());
    expect(onSelect).toHaveBeenCalledWith({
      id: "c3",
      displayName: "Gamma",
      defaultCurrency: "EUR",
      defaultPaymentTerms: 14,
    });
    expect(await screen.findByRole("option", { name: "Gamma" })).toBeTruthy();
  });

  it("starts a list from the first created client", async () => {
    const onSelect = field({ contacts: [] });
    fireEvent.click(screen.getByRole("button", { name: "Create Contact" }));
    fireEvent.change(screen.getByLabelText(/Company \/ Name/), {
      target: { value: "Gamma" },
    });
    h.create.mockResolvedValue({
      ok: true,
      data: {
        id: "c3",
        displayName: "Gamma",
        defaultCurrency: "EUR",
        defaultPaymentTerms: 14,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalled());
    expect(await screen.findByRole("option", { name: "Gamma" })).toBeTruthy();
    expect(
      screen.queryByText("No clients yet. Create one to bill them."),
    ).toBeNull();
  });

  it("does not choose anything when the window is cancelled", () => {
    const onSelect = field();
    fireEvent.click(screen.getByRole("button", { name: "Create Contact" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("focuses the empty hint's box after a refused save", () => {
    field({ contacts: [], error: "Select a client" });
    const box = document.querySelector<HTMLElement>("[data-invalid]");
    expect(box).toBeTruthy();
    expect(box?.getAttribute("tabindex")).toBe("-1");
    expect(box?.textContent).toContain(en.invoices.noClientsYet);
  });

  it("puts the focus on the client field after the first client was created", async () => {
    field({ contacts: [] });
    fireEvent.click(screen.getByRole("button", { name: "Create Contact" }));
    fireEvent.change(screen.getByLabelText(/Company \/ Name/), {
      target: { value: "Gamma" },
    });
    h.create.mockResolvedValue({
      ok: true,
      data: {
        id: "c3",
        displayName: "Gamma",
        defaultCurrency: "EUR",
        defaultPaymentTerms: 14,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(
      () =>
        expect(document.activeElement).toBe(
          screen.getByTestId("client-trigger"),
        ),
      { timeout: 5_000 },
    );
  });
});
