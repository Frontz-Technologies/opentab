// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { CreditNote, Invoice } from "@opentab/db/schema";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

// Cancelling a confirmed document here says what happened to the copy at the
// tax system: cancelled there, or why not, in the user's language.

const m = vi.hoisted(() => ({
  cancelInvoice: vi.fn(),
  cancelCreditNote: vi.fn(),
  cancelIntegrationSubmission: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { warning: m.warning, error: m.error, success: m.success },
}));
vi.mock("@/app/(app)/invoices/actions", () => ({
  publishInvoice: vi.fn(),
  sendInvoice: vi.fn(),
  markAsPaid: vi.fn(),
  cancelInvoice: m.cancelInvoice,
  deleteInvoice: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/integration-actions", () => ({
  retryIntegrationSubmission: vi.fn(),
  cancelIntegrationSubmission: m.cancelIntegrationSubmission,
}));
vi.mock("@/app/(app)/credit-notes/actions", () => ({
  publishCreditNote: vi.fn(),
  sendCreditNote: vi.fn(),
  cancelCreditNote: m.cancelCreditNote,
  deleteCreditNote: vi.fn(),
}));

const { InvoiceActions } =
  await import("../app/(app)/invoices/[id]/invoice-actions");
const { CreditNoteActions } =
  await import("../app/(app)/credit-notes/[id]/credit-note-actions");

const invoice = { id: "i-1", status: 2, origin: "internal" } as Invoice;
const creditNote = {
  id: "c-1",
  status: 2,
  origin: "internal",
  currencyCode: "EUR",
} as CreditNote;

const locales = { en, el, es } as const;

function renderInvoice(messages: typeof en) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <InvoiceActions invoice={invoice} confirmedAtMydata />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByText(messages.invoices.cancel));
}

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(cleanup);

describe.each(["en", "el", "es"] as const)(
  "invoice cancel warning (%s)",
  (l) => {
    const messages = locales[l] as typeof en;

    it.each([
      ["switched_off"],
      ["no_credentials"],
      ["no_cancel"],
      ["failed"],
    ] as const)("says why the copy stays valid: %s", async (reason) => {
      m.cancelInvoice.mockResolvedValue({
        success: true,
        remoteCopies: [{ kind: "mydata", cancelled: false, reason }],
      });
      renderInvoice(messages);
      await vi.waitFor(() =>
        expect(m.warning).toHaveBeenCalledWith(
          messages.invoices.cancelRemote[reason],
        ),
      );
    });

    it("the four reasons read differently", () => {
      const texts = new Set(Object.values(messages.invoices.cancelRemote));
      expect(texts.size).toBe(4);
    });
  },
);

describe("invoice cancel result", () => {
  it("warns nothing when the copy was cancelled there", async () => {
    m.cancelInvoice.mockResolvedValue({
      success: true,
      remoteCopies: [{ kind: "mydata", cancelled: true }],
    });
    renderInvoice(en);
    await vi.waitFor(() => expect(m.cancelInvoice).toHaveBeenCalled());
    expect(m.warning).not.toHaveBeenCalled();
  });

  it("warns nothing when there is no confirmed copy", async () => {
    m.cancelInvoice.mockResolvedValue({ success: true });
    renderInvoice(en);
    await vi.waitFor(() => expect(m.cancelInvoice).toHaveBeenCalled());
    expect(m.warning).not.toHaveBeenCalled();
  });

  it("warns once for each copy that stays valid", async () => {
    m.cancelInvoice.mockResolvedValue({
      success: true,
      remoteCopies: [
        { kind: "a", cancelled: false, reason: "failed" },
        { kind: "b", cancelled: true },
        { kind: "c", cancelled: false, reason: "no_credentials" },
      ],
    });
    renderInvoice(en);
    await vi.waitFor(() => expect(m.warning).toHaveBeenCalledTimes(2));
  });
});

describe.each(["en", "el", "es"] as const)(
  "credit note cancel warning (%s)",
  (l) => {
    const messages = locales[l] as typeof en;

    it("says the confirmed copy stays valid", async () => {
      m.cancelCreditNote.mockResolvedValue({
        success: true,
        remoteCopies: [
          { kind: "mydata", cancelled: false, reason: "credit_note" },
        ],
      });
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <CreditNoteActions creditNote={creditNote} confirmedAtMydata />
        </NextIntlClientProvider>,
      );
      fireEvent.click(screen.getByText(messages.creditNotes.cancel));
      await vi.waitFor(() =>
        expect(m.warning).toHaveBeenCalledWith(
          messages.creditNotes.cancelRemote.credit_note,
        ),
      );
    });
  },
);

describe("the manual cancel at the tax system", () => {
  it.each([
    ["NO_CREDENTIALS", "mydataCancelNoCredentials"],
    ["CANCEL_UNSUPPORTED", "mydataCancelNoCancel"],
  ] as const)("%s shows its own message", async (errorCode, key) => {
    m.cancelIntegrationSubmission.mockResolvedValue({
      success: false,
      error: "English only",
      errorCode,
    });
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <InvoiceActions invoice={invoice} mydataStatus={3} confirmedAtMydata />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByText(en.invoices.mydataCancel));
    await vi.waitFor(() =>
      expect(m.error).toHaveBeenCalledWith(en.invoices[key]),
    );
  });
});
