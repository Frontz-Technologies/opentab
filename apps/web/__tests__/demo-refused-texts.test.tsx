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
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

const m = vi.hoisted(() => ({
  toastError: vi.fn(),
  updateAiSettings: vi.fn(),
  testAiConnection: vi.fn(),
  saveMailbox: vi.fn(),
  testMailbox: vi.fn(),
  updateProfile: vi.fn(),
  changePassword: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: m.toastError } }));
vi.mock("@/lib/actions/ai-settings", () => ({
  updateAiSettings: m.updateAiSettings,
  testAiConnection: m.testAiConnection,
  deleteApiKey: vi.fn(),
  checkModelCapabilities: vi.fn(),
}));
vi.mock("@/components/settings/ai-provider-fields", () => ({
  AiProviderFields: () => null,
}));
vi.mock("@/app/(app)/settings/integrations/mailbox/actions", () => ({
  saveMailbox: m.saveMailbox,
  testMailbox: m.testMailbox,
  disconnectMailbox: vi.fn(),
}));
vi.mock("@/app/(app)/settings/account/actions", () => ({
  updateProfile: m.updateProfile,
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: { changePassword: m.changePassword },
}));

import { AiSettingsForm } from "../components/settings/ai-settings-form";
import { MailboxForm } from "../app/(app)/settings/integrations/mailbox/mailbox-form";
import { AccountForm } from "../app/(app)/settings/account/account-form";

type Messages = typeof en;
const locales: [string, Messages][] = [
  ["en", en],
  ["el", el as Messages],
  ["es", es as Messages],
];

/** What a refused capability returns for the demo account. */
const demoRefusal = {
  ok: false,
  error: {
    code: "forbidden",
    message: "Not available in the demo account.",
    issues: [{ path: "reason", message: "demo" }],
  },
};
const rolelessRefusal = {
  ok: false,
  error: { code: "forbidden", message: "x" },
};

function inLocale(locale: string, messages: Messages, ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

const aiForm = (
  <AiSettingsForm
    initialData={{
      enabled: true,
      chatModel: null,
      extractionModel: null,
      apiKeyLast4: null,
      hasApiKey: false,
      receiptExtractionEnabled: false,
      apiKeyOverriddenByEnv: false,
      chatModelOverriddenByEnv: false,
      extractionModelOverriddenByEnv: false,
      baseUrl: null,
      baseUrlOverriddenByEnv: false,
    }}
    presets={
      [
        { id: "openrouter", baseUrl: "", modelHintKey: "modelHintOpenrouter" },
      ] as unknown as React.ComponentProps<typeof AiSettingsForm>["presets"]
    }
    initialPresetId="openrouter"
    deploymentBaseUrl={null}
    baseUrlRejected={false}
  />
);

const mailboxForm = (
  <MailboxForm
    account={{
      preset: "custom",
      host: "mail.acme-books.test",
      port: 993,
      security: "tls",
      username: "robot@acme-books.test",
      folder: "Invoices",
      maxAgeDays: 30,
      enabled: true,
    }}
    presets={[{ id: "custom", host: null, port: 993, security: "tls" }]}
  />
);

describe.each(locales)(
  "a step the demo account may not take (%s)",
  (locale, messages) => {
    const demoText = messages.common.demoNotAvailable;
    const permissionText = messages.common.noPermission;

    beforeEach(() => {
      for (const fn of Object.values(m)) fn.mockReset();
    });
    afterEach(cleanup);

    const shown = () => document.body.textContent ?? "";

    it("saving the AI settings says the demo has no access", async () => {
      m.updateAiSettings.mockResolvedValue(demoRefusal);
      inLocale(locale, messages, aiForm);
      fireEvent.click(
        screen.getByRole("button", { name: messages.settingsAi.save }),
      );
      await waitFor(() => expect(m.toastError).toHaveBeenCalled());
      expect(m.toastError).toHaveBeenCalledWith(demoText);
    });

    it("testing the AI connection says the demo has no access", async () => {
      m.testAiConnection.mockResolvedValue(demoRefusal);
      inLocale(locale, messages, aiForm);
      fireEvent.click(
        screen.getByRole("button", { name: messages.settingsAi.test }),
      );
      // The wait text is replaced by the sentence; it stays no toast.
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toBe(demoText),
      );
    });

    it("a role without the right still gets the permission text", async () => {
      m.updateAiSettings.mockResolvedValue(rolelessRefusal);
      inLocale(locale, messages, aiForm);
      fireEvent.click(
        screen.getByRole("button", { name: messages.settingsAi.save }),
      );
      await waitFor(() => expect(m.toastError).toHaveBeenCalled());
      expect(m.toastError).toHaveBeenCalledWith(permissionText);
    });

    it.each([
      ["saving the mailbox", "saveMailbox", "save"],
      ["testing the mailbox", "testMailbox", "test"],
    ] as const)(
      "%s says the demo has no access",
      async (_name, action, label) => {
        m[action].mockResolvedValue(demoRefusal);
        inLocale(locale, messages, mailboxForm);
        fireEvent.click(
          screen.getByRole("button", {
            name: messages.settings.mailbox[label],
          }),
        );
        await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
        expect(screen.getByRole("alert").textContent).toContain(demoText);
        expect(shown()).not.toContain(permissionText);
      },
    );

    it("changing the password says the demo has no access", async () => {
      m.changePassword.mockResolvedValue({
        error: { status: 403, code: "DEMO_LIMIT", message: "x" },
      });
      const { container } = inLocale(
        locale,
        messages,
        <AccountForm
          initialData={{ name: "Demo", email: "demo@example.test" }}
        />,
      );
      for (const name of [
        "currentPassword",
        "newPassword",
        "confirmPassword",
      ]) {
        fireEvent.change(container.querySelector(`input[name="${name}"]`)!, {
          target: { value: "same-password-1" },
        });
      }
      fireEvent.submit(
        container.querySelector('input[name="newPassword"]')!.closest("form")!,
      );
      await waitFor(() => expect(shown()).toContain(demoText));
      expect(shown()).not.toContain(
        messages.settingsAccount.passwordChangeFailed,
      );
    });
  },
);
