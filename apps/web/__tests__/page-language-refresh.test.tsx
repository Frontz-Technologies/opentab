// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  signIn: vi.fn(),
  saveGeneral: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    refresh: mocks.refresh,
  }),
}));
vi.mock("@/lib/auth-client", () => ({ signIn: { email: mocks.signIn } }));
vi.mock("../app/(auth)/login/actions", () => ({
  getDemoCredentialsAction: vi.fn(),
}));
vi.mock("../app/(app)/settings/general/actions", () => ({
  updateGeneralSettings: mocks.saveGeneral,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { LoginForm } from "../app/(auth)/login/login-form";
import { GeneralForm } from "../app/(app)/settings/general/general-form";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function inEnglish(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      {ui}
    </NextIntlClientProvider>,
  );
}

// The root layout sets <html lang> from the signed-in user, so a navigation
// that keeps the old layout leaves the old language until a full page load.
describe("page language follows the user without a full page load", () => {
  it("re-renders the layout after signing in", async () => {
    mocks.signIn.mockResolvedValue({ data: {}, error: null });
    inEnglish(<LoginForm publicRegistration={false} demoEnabled={false} />);
    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: "ada@example.com" },
    });
    fireEvent.change(document.querySelector('input[type="password"]')!, {
      target: { value: "secret-password" },
    });
    fireEvent.submit(document.querySelector("form")!);

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/dashboard"));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when sign-in fails", async () => {
    mocks.signIn.mockResolvedValue({ error: { status: 401 } });
    inEnglish(<LoginForm publicRegistration={false} demoEnabled={false} />);
    fireEvent.submit(document.querySelector("form")!);

    await waitFor(() => expect(mocks.signIn).toHaveBeenCalled());
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  const initialData = {
    locale: "en",
    dateFormat: "DD/MM/YYYY",
    numberFormat: "eu",
    notifyInvoicePaid: true,
    notifyExpenseApproved: true,
  };

  it("re-renders the layout after the language is saved", async () => {
    mocks.saveGeneral.mockResolvedValue({ ok: true });
    inEnglish(<GeneralForm initialData={initialData} />);
    fireEvent.submit(document.querySelector("form")!);

    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
  });

  it("does not refresh when saving fails", async () => {
    mocks.saveGeneral.mockResolvedValue({
      ok: false,
      error: { code: "forbidden", message: "no" },
    });
    inEnglish(<GeneralForm initialData={initialData} />);
    fireEvent.submit(document.querySelector("form")!);

    await waitFor(() => expect(mocks.saveGeneral).toHaveBeenCalled());
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
