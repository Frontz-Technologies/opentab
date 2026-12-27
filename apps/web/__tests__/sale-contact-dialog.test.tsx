// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/app/(app)/contacts/actions", () => ({ createContact: h.create }));
// Radix Select needs a real browser; a list of buttons is enough here.
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  const Ctx = React.createContext<(v: string) => void>(() => {});
  return {
    Select: ({
      onValueChange,
      children,
    }: {
      onValueChange: (v: string) => void;
      children: React.ReactNode;
    }) => <Ctx.Provider value={onValueChange}>{children}</Ctx.Provider>,
    SelectTrigger: ({
      id,
      children,
    }: {
      id?: string;
      children: React.ReactNode;
    }) => (
      <button type="button" id={id}>
        {children}
      </button>
    ),
    SelectValue: () => null,
    SelectContent: ({ children }: { children: React.ReactNode }) => (
      <ul>{children}</ul>
    ),
    SelectItem: ({
      value,
      children,
    }: {
      value: string;
      children: React.ReactNode;
    }) => {
      const pick = React.useContext(Ctx);
      return (
        <li>
          <button type="button" onClick={() => pick(value)}>
            {children}
          </button>
        </li>
      );
    },
  };
});

import { SaleContactDialog } from "@/app/(app)/invoices/new/sale-contact-dialog";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function dialog(
  overrides: Partial<Parameters<typeof SaleContactDialog>[0]> = {},
) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleContactDialog
        open
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
        {...overrides}
      />
    </NextIntlClientProvider>,
  );
}

const input = (label: RegExp | string) =>
  screen.getByLabelText(label) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Save" });
const formOf = (call: number) => h.create.mock.calls[call][0] as FormData;

describe("SaleContactDialog", () => {
  it("keeps Save disabled until a name is typed", () => {
    dialog();
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input(/Company \/ Name/), {
      target: { value: "ΑΦΟΙ ΠΑΠΑΔΟΠΟΥΛΟΥ" },
    });
    expect((save() as HTMLButtonElement).disabled).toBe(false);
  });

  it("sends a business contact and reports it to the parent", async () => {
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();
    h.create.mockResolvedValue({
      ok: true,
      data: {
        id: "c1",
        displayName: "ΑΦΟΙ ΠΑΠΑΔΟΠΟΥΛΟΥ",
        defaultCurrency: null,
        defaultPaymentTerms: 30,
      },
    });
    dialog({ onCreated, onOpenChange });
    fireEvent.change(input(/Company \/ Name/), {
      target: { value: "ΑΦΟΙ ΠΑΠΑΔΟΠΟΥΛΟΥ" },
    });
    fireEvent.change(input("Tax ID"), { target: { value: "EL123456789" } });
    fireEvent.change(input("Address"), { target: { value: "Odos 1" } });
    fireEvent.change(input("Email"), { target: { value: "a@b.gr" } });
    fireEvent.click(save());
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalled());
    const fd = formOf(0);
    expect(fd.get("type")).toBe("client");
    expect(fd.get("classification")).toBe("business");
    expect(fd.get("company")).toBe("ΑΦΟΙ ΠΑΠΑΔΟΠΟΥΛΟΥ");
    expect(fd.get("email")).toBe("a@b.gr");
    expect(fd.get("vatNumber")).toBe("EL123456789");
    expect(fd.get("addressLine1")).toBe("Odos 1");
    expect(onCreated).toHaveBeenCalledWith({
      id: "c1",
      displayName: "ΑΦΟΙ ΠΑΠΑΔΟΠΟΥΛΟΥ",
      defaultCurrency: null,
      defaultPaymentTerms: 30,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("drops the tax ID and address for an individual", async () => {
    h.create.mockResolvedValue({ ok: true });
    dialog();
    fireEvent.click(screen.getByLabelText(/Type/));
    fireEvent.click(screen.getByRole("button", { name: "Individual" }));
    expect(screen.queryByLabelText("Tax ID")).toBeNull();
    expect(screen.queryByLabelText("Address")).toBeNull();
    fireEvent.change(input(/Company \/ Name/), {
      target: { value: "ΙΩΑΝΝΗΣ" },
    });
    fireEvent.click(save());
    await vi.waitFor(() => expect(h.create).toHaveBeenCalled());
    const fd = formOf(0);
    expect(fd.get("classification")).toBe("individual");
    expect(fd.has("vatNumber")).toBe(false);
    expect(fd.has("addressLine1")).toBe(false);
  });

  it("shows the refusal inside the dialog and keeps the contact to itself", async () => {
    const onCreated = vi.fn();
    h.create.mockResolvedValue({ ok: false, error: { code: "forbidden" } });
    dialog({ onCreated });
    fireEvent.change(input(/Company \/ Name/), { target: { value: "ΑΦΟΙ" } });
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "You don't have permission to do this.",
    );
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("shows the generic failure for any other refusal", async () => {
    h.create.mockResolvedValue({ ok: false, error: { code: "other" } });
    dialog();
    fireEvent.change(input(/Company \/ Name/), { target: { value: "ΑΦΟΙ" } });
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something went wrong. Try again.",
    );
  });

  it("shows Saving... and disables Save while the call is pending", async () => {
    let resolveCreate: (v: {
      ok: boolean;
      error?: { code: string };
    }) => void = () => {};
    h.create.mockImplementation(() => new Promise((r) => (resolveCreate = r)));
    dialog();
    fireEvent.change(input(/Company \/ Name/), { target: { value: "ΑΦΟΙ" } });
    fireEvent.click(save());
    const pending = await screen.findByRole("button", { name: "Saving..." });
    expect((pending as HTMLButtonElement).disabled).toBe(true);
    resolveCreate({ ok: false, error: { code: "other" } });
    await screen.findByRole("alert");
  });

  it("clears the fields when Cancel is pressed", () => {
    const onOpenChange = vi.fn();
    const dialogEl = (open: boolean) => (
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleContactDialog
          open={open}
          onOpenChange={onOpenChange}
          onCreated={vi.fn()}
        />
      </NextIntlClientProvider>
    );
    const { rerender } = render(dialogEl(true));
    fireEvent.change(input(/Company \/ Name/), { target: { value: "Temp" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    rerender(dialogEl(false));
    rerender(dialogEl(true));
    expect(input(/Company \/ Name/).value).toBe("");
  });
});
