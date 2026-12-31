// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

// The myDATA form shows what a capability result says, and the page shows the time of the last good test.

const m = vi.hoisted(() => ({
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  test: vi.fn(),
  save: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: m.refresh }),
}));
vi.mock("sonner", () => ({ toast: { error: m.error, success: m.success } }));
vi.mock("@/app/(app)/settings/integrations/mydata/actions", () => ({
  saveMyDataCredentials: m.save,
  testMyDataConnection: m.test,
  deleteMyDataCredentials: vi.fn(),
}));

const { MyDataSettingsForm } =
  await import("../app/(app)/settings/integrations/mydata/mydata-settings-form");

const credentials = {
  id: "c1",
  aadeUserId: "user1",
  environment: "sandbox",
  isActive: true,
  lastValidatedAt: null,
};

function renderForm() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MyDataSettingsForm credentials={credentials} today="2026-07-15" />
    </NextIntlClientProvider>,
  );
}

const error = (code: string, message: string, issues?: object[]) => ({
  ok: false as const,
  error: { code, message, issues },
});

beforeEach(() => vi.clearAllMocks());

describe("credential form results", () => {
  it("refreshes the page after a good test", async () => {
    m.test.mockResolvedValue({ ok: true, data: { ok: true } });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: /test connection/i }));
    await waitFor(() => expect(m.success).toHaveBeenCalled());
    expect(m.refresh).toHaveBeenCalled();
  });

  it.each([
    "invalid_credentials",
    "unreachable",
    "service_error",
    "decrypt_failed",
    "check_failed",
    "something the service said",
  ])(
    "shows our own text for the reason %s, never the service's, and does not refresh",
    async (reason) => {
      m.test.mockResolvedValue(
        error("external_failed", "service words", [
          { path: "reason", message: reason },
        ]),
      );
      renderForm();
      fireEvent.click(screen.getByRole("button", { name: /test connection/i }));
      await waitFor(() => expect(m.error).toHaveBeenCalled());
      const shown = JSON.stringify(m.error.mock.calls);
      const errors = en.integrations.common.testErrors as Record<
        string,
        string
      >;
      expect(shown).toContain(errors[reason] ?? errors.check_failed);
      expect(shown).not.toContain("service words");
      expect(shown).not.toContain("the service said");
      expect(m.refresh).not.toHaveBeenCalled();
    },
  );

  it("tells how long to wait after a test that came too soon", async () => {
    m.test.mockResolvedValue(
      error("unavailable", "x", [
        { path: "reason", message: "too_soon" },
        { path: "wait", message: "12" },
      ]),
    );
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: /test connection/i }));
    await waitFor(() =>
      expect(JSON.stringify(m.error.mock.calls)).toContain("12"),
    );
  });

  it("shows the permission text when a test is refused", async () => {
    m.test.mockResolvedValue(error("forbidden", "no"));
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: /test connection/i }));
    await waitFor(() =>
      expect(m.error).toHaveBeenCalledWith(en.common.noPermission),
    );
  });

  it("shows a refused start date under its field", async () => {
    m.save.mockResolvedValue(
      error("invalid_input", "x", [
        { path: "reason", message: "start_date_invalid" },
      ]),
    );
    renderForm();
    fireEvent.submit(screen.getByLabelText(/user id|aade/i).closest("form")!);
    await waitFor(() =>
      expect(m.error).toHaveBeenCalledWith(
        en.integrations.mydata.sync.refused.invalid_date,
      ),
    );
  });
});
