// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { CreditNote, Invoice } from "@opentab/db/schema";
import { CREDIT_NOTE_STATUS, INVOICE_STATUS } from "@opentab/db/schema";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

// The send dialog says the document goes to the tax authority only when it
// does: direct submission on and myDATA connected.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/(app)/invoices/actions", () => ({
  publishInvoice: vi.fn(),
  sendInvoice: vi.fn(),
  markAsPaid: vi.fn(),
  cancelInvoice: vi.fn(),
  deleteInvoice: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/integration-actions", () => ({
  retryIntegrationSubmission: vi.fn(),
  cancelIntegrationSubmission: vi.fn(),
}));
vi.mock("@/app/(app)/credit-notes/actions", () => ({
  publishCreditNote: vi.fn(),
  sendCreditNote: vi.fn(),
  cancelCreditNote: vi.fn(),
  deleteCreditNote: vi.fn(),
}));

const { InvoiceActions } =
  await import("../app/(app)/invoices/[id]/invoice-actions");
const { CreditNoteActions } =
  await import("../app/(app)/credit-notes/[id]/credit-note-actions");

const published = {
  id: "i-1",
  status: INVOICE_STATUS.PUBLISHED,
  origin: "internal",
} as Invoice;
const publishedCn = {
  id: "c-1",
  status: CREDIT_NOTE_STATUS.PUBLISHED,
  origin: "opentab",
} as CreditNote;

const locales = { en, el, es };
const confirmMock = vi.fn(() => false);
vi.stubGlobal("confirm", confirmMock);

afterEach(() => {
  cleanup();
  confirmMock.mockClear();
});

describe.each(Object.entries(locales))("send dialog in %s", (locale, msgs) => {
  const wrap = (node: React.ReactNode) =>
    render(
      <NextIntlClientProvider locale={locale} messages={msgs}>
        {node}
      </NextIntlClientProvider>,
    );

  it.each([true, false])("invoice, sends to tax authority: %s", (sends) => {
    wrap(<InvoiceActions invoice={published} sendsToTaxAuthority={sends} />);
    fireEvent.click(screen.getByText(msgs.invoices.send));
    expect(confirmMock).toHaveBeenCalledWith(
      sends ? msgs.invoices.sendConfirmTax : msgs.invoices.sendConfirm,
    );
  });

  it.each([true, false])("credit note, sends to tax authority: %s", (sends) => {
    wrap(
      <CreditNoteActions
        creditNote={publishedCn}
        sendsToTaxAuthority={sends}
      />,
    );
    fireEvent.click(screen.getByText(msgs.creditNotes.send));
    expect(confirmMock).toHaveBeenCalledWith(
      sends ? msgs.creditNotes.sendConfirmTax : msgs.creditNotes.sendConfirm,
    );
  });

  it("the tax texts name myDATA, the plain ones do not", () => {
    expect(msgs.invoices.sendConfirmTax).toContain("myDATA");
    expect(msgs.creditNotes.sendConfirmTax).toContain("myDATA");
    expect(msgs.invoices.sendConfirm).not.toContain("myDATA");
    expect(msgs.creditNotes.sendConfirm).not.toContain("myDATA");
  });
});

describe("myDATA settings text promises no sending by itself", () => {
  it.each(Object.entries(locales))("%s", (_l, msgs) => {
    const m = msgs.integrations.mydata;
    for (const text of [m.description, m.aboutDescription, m.environmentHelp]) {
      expect(text).not.toMatch(
        /transmit|submit|διαβιβ|υποβολ|transmit|enviar facturas reales/i,
      );
    }
    expect(m.sendingOff).toBeTruthy();
  });
});
