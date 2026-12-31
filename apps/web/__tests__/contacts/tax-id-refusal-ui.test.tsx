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

const { saveSupplierMock, toastError } = vi.hoisted(() => ({
  saveSupplierMock: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/bill-supplier-actions", () => ({
  keepExpenseSupplier: saveSupplierMock,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

import { SaveSupplierBanner } from "@/app/(app)/expenses/[id]/save-supplier-banner";
import { ContactQuickCreateDialog } from "@/components/expenses/contact-quick-create-dialog";

const refused = {
  ok: false,
  error: {
    code: "invalid_input",
    message: "English text",
    issues: [{ path: "vatNumber", message: "tax_id_unreadable" }],
  },
};

const LOCALES = [
  ["en", en],
  ["el", el],
  ["es", es],
] as const;

beforeEach(() => {
  saveSupplierMock.mockReset();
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
      saveSupplierMock.mockResolvedValue(refused);
      render(
        wrap(
          <SaveSupplierBanner
            documentId="e1"
            supplierName="Vendor"
            supplierTaxId="n/a"
          />,
        ),
      );
      fireEvent.click(screen.getByText(messages.expenses.saveAsSupplier));
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          messages.saleErrors.unreadableTaxId,
        ),
      );
      expect(messages.saleErrors.unreadableTaxId).toBeTruthy();
    });

    it("the quick-create dialog shows the reason", async () => {
      const create = vi.fn().mockResolvedValue(refused);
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
        await screen.findByText(messages.saleErrors.unreadableTaxId),
      ).toBeTruthy();
      expect(create).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["text_too_long", "entryTooLong"],
      ["contact_name_required", "contactNameRequired"],
    ] as const)("the quick-create dialog words %s", async (message, key) => {
      const create = vi.fn().mockResolvedValue({
        ok: false,
        error: {
          code: "invalid_input",
          message: "English text",
          issues: [{ path: "supplierVat", message }],
        },
      });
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
      expect(await screen.findByText(messages.saleErrors[key])).toBeTruthy();
    });

    it("the quick-create dialog bounds what can be typed", () => {
      render(
        wrap(
          <ContactQuickCreateDialog
            open
            onOpenChange={vi.fn()}
            prefill={{ supplierName: "Vendor", supplierVat: "" }}
            createSupplierContact={vi.fn()}
            onSaved={vi.fn()}
          />,
        ),
      );
      expect(
        screen
          .getByPlaceholderText(messages.contacts.vatNumber)
          .getAttribute("maxlength"),
      ).toBe("50");
    });
  },
);
