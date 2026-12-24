// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

// The generic credential form shows what a capability result says.

const m = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  test: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: m.error, success: m.success } }));
vi.mock("@/app/(app)/settings/integrations/[slug]/actions", () => ({
  saveIntegrationCredentials: m.save,
  testIntegrationConnection: m.test,
  deleteIntegrationCredentials: m.remove,
}));

const { GenericIntegrationSettingsForm } =
  await import("../components/settings/generic-integration-settings-form");

function renderForm() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <GenericIntegrationSettingsForm
        slug="plain"
        label="Plain"
        fields={[{ name: "token", kind: "string", required: true }]}
        publicFields={[]}
        publicValues={{}}
        hasCredentials
        lastValidatedAt={null}
      />
    </NextIntlClientProvider>,
  );
}

const error = (code: string, message: string, issues?: object[]) => ({
  ok: false as const,
  error: { code, message, issues },
});
const testButton = () =>
  screen.getByRole("button", { name: en.integrations.common.testConnection });

beforeEach(() => vi.clearAllMocks());

describe("generic credential form results", () => {
  it("says so after a good test", async () => {
    m.test.mockResolvedValue({ ok: true, data: { ok: true } });
    renderForm();
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(m.success).toHaveBeenCalledWith(
        en.integrations.common.testSuccess,
      ),
    );
  });

  it.each([
    "invalid_credentials",
    "unreachable",
    "service_error",
    "check_failed",
    "something the service said",
  ])(
    "shows our own text for the reason %s, never the service's",
    async (reason) => {
      m.test.mockResolvedValue(
        error("external_failed", "service words", [
          { path: "reason", message: reason },
        ]),
      );
      renderForm();
      fireEvent.click(testButton());
      await waitFor(() => expect(m.error).toHaveBeenCalled());
      const shown = JSON.stringify(m.error.mock.calls);
      const known = reason in en.integrations.common.testErrors;
      const own =
        en.integrations.common.testErrors[
          (known ? reason : "check_failed") as "check_failed"
        ];
      expect(shown).toContain(own);
      expect(shown).not.toContain("service words");
      expect(shown).not.toContain("the service said");
      expect(await screen.findByText(new RegExp(own))).toBeTruthy();
    },
  );

  it("says the stored login cannot be read", async () => {
    m.test.mockResolvedValue(
      error("invalid_state", "x", [
        { path: "reason", message: "decrypt_failed" },
      ]),
    );
    renderForm();
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(JSON.stringify(m.error.mock.calls)).toContain(
        en.integrations.common.testErrors.decrypt_failed,
      ),
    );
  });

  it("tells how long to wait after a test that came too soon", async () => {
    m.test.mockResolvedValue(
      error("unavailable", "x", [
        { path: "reason", message: "too_soon" },
        { path: "wait", message: "12" },
      ]),
    );
    renderForm();
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(JSON.stringify(m.error.mock.calls)).toContain("12"),
    );
    expect(JSON.stringify(m.error.mock.calls)).toContain(
      en.integrations.common.testErrors.too_soon.split("{")[0],
    );
  });

  it("shows the permission text when a test is refused", async () => {
    m.test.mockResolvedValue(error("forbidden", "no"));
    renderForm();
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(m.error).toHaveBeenCalledWith(en.common.noPermission),
    );
  });

  it("shows a refused field under its input", async () => {
    m.save.mockResolvedValue(
      error("invalid_input", "x", [{ path: "token", message: "Too short" }]),
    );
    renderForm();
    const input = screen.getByLabelText("Token") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByText("Too short")).toBeTruthy();
  });

  it("shows the permission text when a delete is refused", async () => {
    m.remove.mockResolvedValue(error("forbidden", "no"));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderForm();
    fireEvent.click(
      screen.getByRole("button", { name: en.integrations.common.delete }),
    );
    await waitFor(() =>
      expect(m.error).toHaveBeenCalledWith(en.common.noPermission),
    );
  });
});
