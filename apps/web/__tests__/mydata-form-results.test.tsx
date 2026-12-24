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
      <MyDataSettingsForm credentials={credentials} />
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

  it("shows our own text after a failed test, never the service's, and does not refresh", async () => {
    m.test.mockResolvedValue(
      error("external_failed", "service words", [
        { path: "reason", message: "check_failed" },
      ]),
    );
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: /test connection/i }));
    await waitFor(() => expect(m.error).toHaveBeenCalled());
    const shown = JSON.stringify(m.error.mock.calls);
    expect(shown).toContain(en.common.capabilityErrors.externalFailed);
    expect(shown).not.toContain("service words");
    expect(m.refresh).not.toHaveBeenCalled();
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
        en.integrations.mydata.sync.startDateInvalid,
      ),
    );
  });
});
