// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { signOut, push, toast } = vi.hoisted(() => ({
  signOut: vi.fn(),
  push: vi.fn(),
  toast: { error: vi.fn() },
}));
vi.mock("@/lib/auth-client", () => ({ signOut }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("sonner", () => ({ toast }));

import { UserMenu } from "@/components/layout/user-menu";

function openMenu() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <UserMenu name="Ada Lovelace" email="ada@example.com" />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button"));
}

describe("UserMenu logout", () => {
  beforeEach(() => {
    signOut.mockReset();
    push.mockReset();
    toast.error.mockReset();
  });

  it("redirects to /login when sign-out succeeds", async () => {
    signOut.mockResolvedValue({ data: {}, error: null });
    openMenu();
    fireEvent.click(await screen.findByText("Log out"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/login"));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("toasts and stays put when sign-out fails", async () => {
    signOut.mockResolvedValue({ data: null, error: { status: 429 } });
    openMenu();
    fireEvent.click(await screen.findByText("Log out"));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Could not log out. Please try again.",
      ),
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("toasts and stays put when the request itself fails", async () => {
    signOut.mockRejectedValue(new Error("network"));
    openMenu();
    fireEvent.click(await screen.findByText("Log out"));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Could not log out. Please try again.",
      ),
    );
    expect(push).not.toHaveBeenCalled();
  });
});
