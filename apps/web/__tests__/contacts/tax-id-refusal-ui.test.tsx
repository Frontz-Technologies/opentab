// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import el from "../../messages/el.json";
import es from "../../messages/es.json";

const { createContactMock, toastError } = vi.hoisted(() => ({
  createContactMock: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/app/(app)/contacts/actions", () => ({
  createContact: createContactMock,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

import { SaveSupplierBanner } from "@/app/(app)/expenses/[id]/save-supplier-banner";
import { ContactQuickCreateDialog } from "@/components/expenses/contact-quick-create-dialog";

const LOCALES = [
  ["en", en],
  ["el", el],
  ["es", es],
] as const;

beforeEach(() => {
  createContactMock.mockReset();
  toastError.mockReset();
});
afterEach(cleanup);

describe.each(LOCALES)(
  "a refused tax ID is shown in %s",
  (locale, messages) => {
    const wrap = (node: React.ReactNode) => (
      <NextIntlClientProvider locale={locale} messages={messages}>
        {node}
      </NextIntlClientProvider>
    );

    it("the save-supplier banner toasts the reason", async () => {
      createContactMock.mockResolvedValue({
        ok: false,
        error: { code: "invalid_input", message: "x" },
      });
      render(
        wrap(
          <SaveSupplierBanner
            expenseId="e1"
            supplierName="Vendor"
            supplierVat="n/a"
          />,
        ),
      );
      fireEvent.click(screen.getByText(messages.expenses.saveAsSupplier));
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          messages.contacts.taxIdUnreadable,
        ),
      );
      expect(messages.contacts.taxIdUnreadable).toBeTruthy();
    });

    it("the quick-create dialog shows the reason", async () => {
      const create = vi
        .fn()
        .mockResolvedValue({ success: false, error: "unreadable_tax_id" });
      render(
        wrap(
          <ContactQuickCreateDialog
            open
            onOpenChange={vi.fn()}
            prefill={{ supplierName: "Vendor", supplierVat: "n/a" }}
            createSupplierContact={create}
            onSaved={vi.fn()}
          />,
        ),
      );
      fireEvent.submit(
        screen.getByPlaceholderText(messages.contacts.contactName),
      );
      expect(
        await screen.findByText(messages.contacts.taxIdUnreadable),
      ).toBeTruthy();
      expect(create).toHaveBeenCalledTimes(1);
    });

    it("the quick-create dialog says an entry is too long", async () => {
      const create = vi
        .fn()
        .mockResolvedValue({ success: false, error: "input_too_long" });
      render(
        wrap(
          <ContactQuickCreateDialog
            open
            onOpenChange={vi.fn()}
            prefill={{ supplierName: "Vendor", supplierVat: "" }}
            createSupplierContact={create}
            onSaved={vi.fn()}
          />,
        ),
      );
      fireEvent.submit(
        screen.getByPlaceholderText(messages.contacts.contactName),
      );
      expect(
        await screen.findByText(messages.contacts.inputTooLong),
      ).toBeTruthy();
      expect(screen.queryByText("input_too_long")).toBeNull();
    });
  },
);
