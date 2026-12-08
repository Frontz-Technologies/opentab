// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { Invoice } from "@opentab/db/schema";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

// An invoice that was issued in another system is refused by the server with
// the code `external_invoice`. A page that was open before the invoice was
// imported must tell the user why, in the user's language.

const m = vi.hoisted(() => ({
  publishInvoice: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: m.toastError, success: vi.fn() },
}));
vi.mock("@/app/(app)/invoices/actions", () => ({
  publishInvoice: m.publishInvoice,
  sendInvoice: vi.fn(),
  markAsPaid: vi.fn(),
  cancelInvoice: vi.fn(),
  deleteInvoice: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/integration-actions", () => ({
  retryIntegrationSubmission: vi.fn(),
  cancelIntegrationSubmission: vi.fn(),
}));

const { InvoiceActions } =
  await import("../app/(app)/invoices/[id]/invoice-actions");

const draft = { id: "i-1", status: 1, origin: "internal" } as Invoice;

function renderActions(messages: typeof en) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <InvoiceActions invoice={draft} />
    </NextIntlClientProvider>,
  );
}

describe("InvoiceActions: refusal of an invoice issued elsewhere", () => {
  beforeEach(() => {
    m.toastError.mockClear();
    m.publishInvoice.mockReset();
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  it("shows the refusal message when the server refuses", async () => {
    m.publishInvoice.mockResolvedValue({
      success: false,
      error: "external_invoice",
    });
    renderActions(en);
    fireEvent.click(screen.getByRole("button", { name: /publish/i }));
    await waitFor(() =>
      expect(m.toastError).toHaveBeenCalledWith(
        en.common.externalInvoiceRefused,
      ),
    );
  });

  it("shows nothing when the action works", async () => {
    m.publishInvoice.mockResolvedValue({ success: true });
    renderActions(en);
    fireEvent.click(screen.getByRole("button", { name: /publish/i }));
    await waitFor(() => expect(m.publishInvoice).toHaveBeenCalled());
    expect(m.toastError).not.toHaveBeenCalled();
  });

  it("keeps the activity download on an imported invoice, where the paid mark is logged", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <InvoiceActions
          invoice={{ id: "i-2", status: 2, origin: "external" } as Invoice}
        />
      </NextIntlClientProvider>,
    );
    expect(
      screen.getByRole("button", { name: en.invoices.downloadActivityCsv }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^publish$/i })).toBeNull();
  });

  it("has the message in every language", () => {
    for (const messages of [en, el, es]) {
      expect(messages.common.externalInvoiceRefused.length).toBeGreaterThan(10);
    }
  });
});
