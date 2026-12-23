// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { Invoice } from "@opentab/db/schema";
import { COUNTRY_INTEGRATION_SUBMISSION_STATUS } from "@opentab/db/schema";
import en from "../messages/en.json";

// An invoice can be refused for two reasons at once; they are stored joined
// with "; " and each one must show in words, not as a code.

const m = vi.hoisted(() => ({
  retry: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: m.toastError, success: vi.fn() },
}));
vi.mock("@/app/(app)/invoices/actions", () => ({
  publishInvoice: vi.fn(),
  sendInvoice: vi.fn(),
  markAsPaid: vi.fn(),
  cancelInvoice: vi.fn(),
  deleteInvoice: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/integration-actions", () => ({
  retryIntegrationSubmission: m.retry,
  cancelIntegrationSubmission: vi.fn(),
}));

const { InvoiceActions } =
  await import("../app/(app)/invoices/[id]/invoice-actions");

it("shows two stored refusals as two sentences in the retry message", async () => {
  m.retry.mockResolvedValue({
    success: false,
    error: "vat:rate_not_supported; amounts:lines_mismatch",
  });
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <InvoiceActions
        invoice={{ id: "i-1", status: 3, origin: "internal" } as Invoice}
        mydataStatus={COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED}
      />
    </NextIntlClientProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: en.invoices.mydataRetry }),
  );
  await waitFor(() =>
    expect(m.toastError).toHaveBeenCalledWith(
      `${en.invoices.vatRateNotSupported}; ${en.invoices.lineTotalsMismatch}`,
    ),
  );
});

it("offers no retry on a cancelled invoice", () => {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <InvoiceActions
        invoice={{ id: "i-2", status: 5, origin: "internal" } as Invoice}
        mydataStatus={COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED}
      />
    </NextIntlClientProvider>,
  );
  expect(
    screen.queryByRole("button", { name: en.invoices.mydataRetry }),
  ).toBeNull();
});
