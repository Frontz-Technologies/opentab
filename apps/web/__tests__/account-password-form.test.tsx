// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { changePassword } = vi.hoisted(() => ({ changePassword: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authClient: { changePassword } }));
vi.mock("../app/(app)/settings/account/actions", () => ({
  updateProfile: vi.fn(),
}));

import { AccountForm } from "../app/(app)/settings/account/account-form";

function fill(label: string, value: string) {
  fireEvent.change(document.querySelector(`input[name="${label}"]`)!, {
    target: { value },
  });
}

function submit(current: string, next: string, confirm: string) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AccountForm initialData={{ name: "Ada", email: "ada@example.com" }} />
    </NextIntlClientProvider>,
  );
  fill("currentPassword", current);
  fill("newPassword", next);
  fill("confirmPassword", confirm);
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
}

describe("AccountForm password change", () => {
  beforeEach(() => changePassword.mockReset());

  it("asks the auth route to end the other sessions and clears the fields", async () => {
    changePassword.mockResolvedValue({ data: {}, error: null });
    submit("old-password-1", "new-password-2", "new-password-2");
    expect(
      await screen.findByText("Password changed successfully"),
    ).toBeTruthy();
    expect(changePassword).toHaveBeenCalledWith({
      currentPassword: "old-password-1",
      newPassword: "new-password-2",
      revokeOtherSessions: true,
    });
    expect(
      document.querySelector<HTMLInputElement>('input[name="newPassword"]')!
        .value,
    ).toBe("");
  });

  it("shows a mismatch without calling the server", async () => {
    submit("old-password-1", "new-password-2", "other-password-3");
    expect(await screen.findByText("Passwords do not match")).toBeTruthy();
    expect(changePassword).not.toHaveBeenCalled();
  });

  it("says when the current password is wrong", async () => {
    changePassword.mockResolvedValue({
      data: null,
      error: { code: "INVALID_PASSWORD" },
    });
    submit("bad", "new-password-2", "new-password-2");
    expect(
      await screen.findByText("Current password is incorrect"),
    ).toBeTruthy();
  });

  it("says when the new password is too short, not that the current one is wrong", async () => {
    changePassword.mockResolvedValue({
      data: null,
      error: { code: "PASSWORD_TOO_SHORT" },
    });
    submit("old-password-1", "short", "short");
    await waitFor(() =>
      expect(
        screen.getByText("The new password must be at least 8 characters"),
      ).toBeTruthy(),
    );
    expect(screen.queryByText("Current password is incorrect")).toBeNull();
  });
});
