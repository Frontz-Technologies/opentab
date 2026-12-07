// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { createMock, revokeMock, refreshMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  revokeMock: vi.fn(),
  refreshMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));
vi.mock("@/app/(app)/accountant/share-actions", () => ({
  createShareLink: createMock,
  revokeShareLink: revokeMock,
  emailShareLink: vi.fn(),
  getShareActivity: vi.fn().mockResolvedValue({ success: true, events: [] }),
}));

import { ShareDialog } from "@/app/(app)/accountant/share-dialog";

const created = {
  success: true,
  link: "https://app.example.test/share/package/T",
  token: "T",
  password: "ABCD-EFGH-JKMN-PQRS",
  expiresAt: "2026-04-10T10:00:00.000Z",
  emailAvailable: false,
  privateHost: false,
};

function renderDialog(sharedUntil: string | null = null) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ShareDialog packageId="p-1" sharedUntil={sharedUntil} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByTestId("share-open"));
}

describe("ShareDialog keeps the one-time password", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates one share on a double click", async () => {
    let resolve!: (v: unknown) => void;
    createMock.mockReturnValue(new Promise((r) => (resolve = r)));
    renderDialog();
    const button = screen.getByTestId("share-create");
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(createMock).toHaveBeenCalledTimes(1);
    await act(async () => resolve(created));
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("stays open on Escape while the request runs and after the password shows", async () => {
    let resolve!: (v: unknown) => void;
    createMock.mockReturnValue(new Promise((r) => (resolve = r)));
    renderDialog();
    fireEvent.click(screen.getByTestId("share-create"));

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(screen.getByTestId("share-create")).toBeTruthy();

    await act(async () => resolve(created));
    const field = (await screen.findByTestId(
      "share-password-value",
    )) as HTMLInputElement;
    expect(field.value).toBe("ABCD-EFGH-JKMN-PQRS");

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(screen.getByTestId("share-password-value")).toBeTruthy();
  });

  it("closes only with Done, and clears the password", async () => {
    createMock.mockResolvedValue(created);
    renderDialog();
    fireEvent.click(screen.getByTestId("share-create"));
    await screen.findByTestId("share-password-value");

    fireEvent.click(screen.getByTestId("share-done"));
    await waitFor(() =>
      expect(screen.queryByTestId("share-password-value")).toBeNull(),
    );
    expect(refreshMock).toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("ABCD-EFGH-JKMN-PQRS");
  });

  it("shows an error after a failed request and allows a retry", async () => {
    createMock.mockRejectedValueOnce(new Error("network"));
    renderDialog();
    fireEvent.click(screen.getByTestId("share-create"));
    expect(await screen.findByRole("alert")).toBeTruthy();

    createMock.mockResolvedValueOnce(created);
    fireEvent.click(screen.getByTestId("share-create"));
    expect(await screen.findByTestId("share-password-value")).toBeTruthy();
    expect(createMock).toHaveBeenCalledTimes(2);
  });

  it("warns that a new link stops the old one", () => {
    renderDialog("2026-04-10T10:00:00.000Z");
    expect(document.body.textContent).toContain("stops the old link");
  });
});
