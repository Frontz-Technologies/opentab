// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { Invoice, Quote } from "@opentab/db/schema";
import en from "../messages/en.json";

// The database is down when Save is pressed: the call to the server action
// rejects. The screen stays, the user sees a message, the error is reported.

const m = vi.hoisted(() => ({
  publishInvoice: vi.fn(),
  convertToInvoice: vi.fn(),
  toastError: vi.fn(),
  capture: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: m.toastError, success: vi.fn() },
}));
vi.mock("@sentry/nextjs", () => ({ captureException: m.capture }));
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
vi.mock("@/app/(app)/quotes/actions", () => ({
  sendQuote: vi.fn(),
  acceptQuote: vi.fn(),
  rejectQuote: vi.fn(),
  convertToInvoice: m.convertToInvoice,
  deleteQuote: vi.fn(),
}));

const { callAction } = await import("@/components/forms/call-action");
const { InvoiceActions } =
  await import("../app/(app)/invoices/[id]/invoice-actions");
const { QuoteActions } = await import("../app/(app)/quotes/[id]/quote-actions");

const withDigest = Object.assign(new Error("An error occurred"), {
  digest: "1234567890",
});
const rejections = [
  ["a server error with a digest", withDigest],
  ["a network error", new TypeError("Failed to fetch")],
] as const;

function inIntl(ui: React.ReactElement) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("a rejected server action call", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  it.each(rejections)(
    "callAction reports %s and returns null",
    async (_, err) => {
      expect(await callAction(() => Promise.reject(err))).toBeNull();
      expect(m.capture).toHaveBeenCalledWith(err, expect.anything());
    },
  );

  it("callAction passes a redirect through", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/login;307;",
    });
    await expect(callAction(() => Promise.reject(redirect))).rejects.toBe(
      redirect,
    );
    expect(m.capture).not.toHaveBeenCalled();
  });

  it.each(rejections)(
    "invoice screen shows the message for %s",
    async (_, err) => {
      m.publishInvoice.mockRejectedValue(err);
      inIntl(
        <InvoiceActions
          invoice={{ id: "i-1", status: 1, origin: "internal" } as Invoice}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /publish/i }));
      await waitFor(() =>
        expect(m.toastError).toHaveBeenCalledWith(en.common.invoiceSaveFailed),
      );
    },
  );

  it.each(rejections)(
    "quote screen shows the message for %s",
    async (_, err) => {
      m.convertToInvoice.mockRejectedValue(err);
      inIntl(<QuoteActions quote={{ id: "q-1", status: 3 } as Quote} />);
      fireEvent.click(screen.getByRole("button", { name: /invoice/i }));
      await waitFor(() =>
        expect(m.toastError).toHaveBeenCalledWith(en.common.invoiceSaveFailed),
      );
    },
  );
});
