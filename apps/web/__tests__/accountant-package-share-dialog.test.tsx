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

const { createMock, revokeMock, refreshMock, emailMock } = vi.hoisted(() => ({
  emailMock: vi.fn(),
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
  emailShareLink: emailMock,
  getShareActivity: vi
    .fn()
    .mockResolvedValue({ ok: true, data: { events: [] } }),
}));

import { ShareDialog } from "@/app/(app)/accountant/share-dialog";

const created = {
  id: "p-1",
  link: "https://app.example.test/share/package/T",
  token: "T",
  password: "ABCD-EFGH-JKMN-PQRS",
  expiresAt: "2026-04-10T10:00:00.000Z",
  emailAvailable: false,
  privateHost: false,
};

const format = {
  dateFormat: "DD/MM/YYYY",
  numberFormat: "eu",
  timeZone: "Europe/Athens",
} as const;

function renderDialog(sharedUntil: string | null = null) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ShareDialog packageId="p-1" sharedUntil={sharedUntil} format={format} />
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
    await act(async () => resolve({ ok: true, data: created }));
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

    await act(async () => resolve({ ok: true, data: created }));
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
    createMock.mockResolvedValue({ ok: true, data: created });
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

    createMock.mockResolvedValueOnce({ ok: true, data: created });
    fireEvent.click(screen.getByTestId("share-create"));
    expect(await screen.findByTestId("share-password-value")).toBeTruthy();
    expect(createMock).toHaveBeenCalledTimes(2);
  });

  it("warns that a new link stops the old one", () => {
    renderDialog("2026-04-10T10:00:00.000Z");
    expect(document.body.textContent).toContain("stops the old link");
  });

  it("writes the end of the link in the user's date format and time zone", () => {
    // 22:30 UTC on 10 April is already 11 April in Athens.
    renderDialog("2026-04-10T22:30:00.000Z");
    expect(screen.getByTestId("share-open").textContent).toContain(
      "11/04/2026",
    );
  });

  it("sends the email only after a second, explicit confirmation", async () => {
    createMock.mockResolvedValue({
      ok: true,
      data: { ...created, emailAvailable: true },
    });
    emailMock.mockResolvedValue({ ok: true, data: { sent: true } });
    renderDialog();
    fireEvent.click(screen.getByTestId("share-create"));
    await screen.findByTestId("share-password-value");

    fireEvent.change(screen.getByTestId("share-email-input"), {
      target: { value: "acc@example.test" },
    });
    fireEvent.click(screen.getByTestId("share-email-send"));
    expect(emailMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "Send the link to acc@example.test?",
    );

    fireEvent.click(screen.getByTestId("share-email-confirm"));
    await screen.findByText(en.accountantShare.dialog.emailSent);
    expect(emailMock).toHaveBeenCalledTimes(1);
    expect(emailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: "acc@example.test",
        confirmed: true,
      }),
    );
  });

  it("shows the limit text when the email is refused", async () => {
    createMock.mockResolvedValue({
      ok: true,
      data: { ...created, emailAvailable: true },
    });
    emailMock.mockResolvedValue({
      ok: false,
      error: {
        code: "unavailable",
        message: "limit",
        issues: [{ path: "reason", message: "packageLimit" }],
      },
    });
    renderDialog();
    fireEvent.click(screen.getByTestId("share-create"));
    await screen.findByTestId("share-password-value");
    fireEvent.change(screen.getByTestId("share-email-input"), {
      target: { value: "acc@example.test" },
    });
    fireEvent.click(screen.getByTestId("share-email-send"));
    fireEvent.click(screen.getByTestId("share-email-confirm"));
    expect(
      await screen.findByText(en.accountantShare.dialog.error.packageLimit),
    ).toBeTruthy();
  });
});
