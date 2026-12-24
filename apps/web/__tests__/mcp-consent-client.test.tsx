// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { consent } = vi.hoisted(() => ({ consent: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({
  authClient: { oauth2: { consent } },
}));

import { ConsentClient } from "../app/(auth)/consent/consent-client";

const BOX = "May suggest changes. Each one waits for your approval in OpenTab.";

function renderClient(canSuggest: boolean, writeScope?: string) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ConsentClient
        clientName="Example Assistant"
        clientHost="client.example.com"
        redirectHost={null}
        canSuggest={canSuggest}
        scopes={["mcp:read", "offline_access"]}
        writeScope={writeScope}
      />
    </NextIntlClientProvider>,
  );
}

describe("ConsentClient answer", () => {
  beforeEach(() => {
    consent.mockReset();
    consent.mockResolvedValue({ data: { url: "/dashboard" }, error: null });
  });

  it("sends the read list with no write when the box is left unticked", async () => {
    renderClient(true, "mcp:write");
    fireEvent.click(screen.getByText("Allow read-only access"));
    await waitFor(() =>
      expect(consent).toHaveBeenCalledWith({
        accept: true,
        scope: "mcp:read offline_access",
      }),
    );
  });

  it("adds write only when the box is ticked", async () => {
    renderClient(true, "mcp:write");
    fireEvent.click(screen.getByRole("checkbox", { name: BOX }));
    fireEvent.click(screen.getByText("Allow access with suggestions"));
    await waitFor(() =>
      expect(consent).toHaveBeenCalledWith({
        accept: true,
        scope: "mcp:read offline_access mcp:write",
      }),
    );
  });

  it("never sends write when it was not asked for, and always sends a scope", async () => {
    renderClient(false);
    fireEvent.click(screen.getByText("Allow read-only access"));
    await waitFor(() =>
      expect(consent).toHaveBeenCalledWith({
        accept: true,
        scope: "mcp:read offline_access",
      }),
    );
  });

  it("denying with the box ticked sends no write", async () => {
    renderClient(true, "mcp:write");
    fireEvent.click(screen.getByRole("checkbox", { name: BOX }));
    fireEvent.click(screen.getByText("Deny"));
    await waitFor(() =>
      expect(consent).toHaveBeenCalledWith({
        accept: false,
        scope: "mcp:read offline_access",
      }),
    );
  });

  it("shows the read-only sentence until the box is ticked, then one about suggestions", () => {
    renderClient(true, "mcp:write");
    expect(
      screen.getByText(/Read-only access to your organisation/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: BOX }));
    expect(
      screen.queryByText(/Read-only access to your organisation/),
    ).toBeNull();
    expect(
      screen.getByText(/The app can read them and suggest changes/),
    ).toBeTruthy();
  });
});
