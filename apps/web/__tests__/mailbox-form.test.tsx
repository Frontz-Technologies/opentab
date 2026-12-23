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

const { saveMailbox, testMailbox, disconnectMailbox } = vi.hoisted(() => ({
  saveMailbox: vi.fn(),
  testMailbox: vi.fn(),
  disconnectMailbox: vi.fn(),
}));

vi.mock("@/app/(app)/settings/integrations/mailbox/actions", () => ({
  saveMailbox,
  testMailbox,
  disconnectMailbox,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
// Radix Select needs a real browser; a list of buttons is enough here.
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  const Ctx = React.createContext<(v: string) => void>(() => {});
  return {
    Select: ({
      onValueChange,
      children,
    }: {
      onValueChange: (v: string) => void;
      children: React.ReactNode;
    }) => <Ctx.Provider value={onValueChange}>{children}</Ctx.Provider>,
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: React.ReactNode }) => (
      <ul>{children}</ul>
    ),
    SelectItem: ({
      value,
      children,
    }: {
      value: string;
      children: React.ReactNode;
    }) => {
      const pick = React.useContext(Ctx);
      return (
        <li>
          <button type="button" onClick={() => pick(value)}>
            {children}
          </button>
        </li>
      );
    },
  };
});

import {
  MailboxForm,
  type PresetOption,
  type SavedMailbox,
} from "../app/(app)/settings/integrations/mailbox/mailbox-form";

const presets: PresetOption[] = [
  { id: "gmail", host: "imap.gmail.com", port: 993, security: "tls" },
  { id: "fastmail", host: "imap.fastmail.com", port: 993, security: "tls" },
  { id: "custom", host: null, port: 993, security: "tls" },
];

const saved: SavedMailbox = {
  preset: "custom",
  host: "mail.acme-books.test",
  port: 993,
  security: "tls",
  username: "robot@acme-books.test",
  folder: "Invoices",
  maxAgeDays: 30,
  enabled: true,
};

function show(account: SavedMailbox | null = null) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MailboxForm account={account} presets={presets} />
    </NextIntlClientProvider>,
  );
}

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

describe("MailboxForm", () => {
  beforeEach(() => {
    saveMailbox.mockReset();
    testMailbox.mockReset();
  });
  afterEach(cleanup);

  it("a preset fills the server, port and security, and shows its help", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Fastmail" }));
    expect(field("Server").value).toBe("imap.fastmail.com");
    expect(field("Port").value).toBe("993");
    expect(
      screen.getByText(/Create an app password for this connection/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Other (IMAP)" }));
    expect(field("Server").value).toBe("");
  });

  it("warns that a Microsoft host no longer takes a password", () => {
    show();
    fireEvent.change(field("Server"), {
      target: { value: "outlook.office365.com" },
    });
    expect(screen.getByText(/no longer accept a password/)).toBeTruthy();
  });

  it("shows an empty password field for a saved account and asks again after a host change", () => {
    show(saved);
    const password = field("Password");
    expect(password.value).toBe("");
    expect(password.placeholder).toBe("A password is saved");
    expect(screen.queryByText(/Enter the password again/)).toBeNull();
    fireEvent.change(field("Server"), {
      target: { value: "other.example.test" },
    });
    expect(screen.getByText(/Enter the password again/)).toBeTruthy();
  });

  it("offers only the saved folder before a test, and the Inbox with a warning", () => {
    show({ ...saved, folder: "INBOX" });
    expect(
      screen.getByText(/may hold mail that is not about invoices/),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "INBOX" })).toHaveLength(1);
  });

  it("fills the folder list with counts after a test and keeps the saved folder", async () => {
    testMailbox.mockResolvedValue({
      ok: true,
      data: {
        truncated: false,
        folders: [
          { path: "INBOX", messages: 3 },
          { path: "Receipts", messages: 600 },
        ],
      },
    });
    show(saved);
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Receipts (600 messages)" }),
      ).toBeTruthy(),
    );
    expect(
      screen.getByRole("button", { name: "INBOX (3 messages)" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invoices" })).toBeTruthy();
    expect(
      screen.queryByText(/may hold mail that is not about invoices/),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Receipts (600 messages)" }),
    );
    expect(
      screen.getByText(/may hold mail that is not about invoices/),
    ).toBeTruthy();
  });

  it("offers a text field for the folder when the list was cut", async () => {
    testMailbox.mockResolvedValue({
      ok: true,
      data: { truncated: true, folders: [{ path: "INBOX", messages: 3 }] },
    });
    show(saved);
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(screen.getByText(/Only the first 1 folders/)).toBeTruthy(),
    );
    expect(screen.getByText(/The list was cut/)).toBeTruthy();
    const input = field("Folder to read");
    expect(input.value).toBe("Invoices");
    fireEvent.change(input, { target: { value: "Archive/2031" } });
    expect(field("Folder to read").value).toBe("Archive/2031");
  });

  it("words an error code and never echoes the typed password", async () => {
    testMailbox.mockResolvedValue({
      ok: false,
      error: {
        code: "external_failed",
        message: "x",
        issues: [{ path: "reason", message: "auth_failed" }],
      },
    });
    const { container } = show(saved);
    fireEvent.change(field("Password"), { target: { value: "s3cret-typed" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(
        screen.getByText(/did not accept this user name and password/),
      ).toBeTruthy(),
    );
    expect(container.textContent).not.toContain("s3cret-typed");
  });

  it("sends the typed password once, then empties the field", async () => {
    saveMailbox.mockResolvedValue({ ok: true });
    show(saved);
    fireEvent.change(field("Password"), { target: { value: "s3cret-typed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(field("Password").value).toBe(""));
    expect(saveMailbox).toHaveBeenCalledTimes(1);
    expect(saveMailbox.mock.calls[0][0]).toMatchObject({
      host: "mail.acme-books.test",
      password: "s3cret-typed",
      folder: "Invoices",
      maxAgeDays: 30,
    });
  });

  it("has no switch for a saved mailbox and sends the loaded value", async () => {
    saveMailbox.mockResolvedValue({ ok: true });
    show({ ...saved, enabled: false });
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.change(field("First read: mail from the last (days)"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saveMailbox).toHaveBeenCalledTimes(1));
    const sent = saveMailbox.mock.calls[0][0];
    expect(sent).toMatchObject({ maxAgeDays: 10 });
    expect(sent.enabled).toBe(false);
  });

  it("lets a new mailbox start paused", async () => {
    saveMailbox.mockResolvedValue({ ok: true });
    show();
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.change(field("User name"), { target: { value: "a@b.test" } });
    fireEvent.change(field("Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saveMailbox).toHaveBeenCalledTimes(1));
    expect(saveMailbox.mock.calls[0][0].enabled).toBe(false);
  });

  it("states that the first-read window applies to the first read only", () => {
    show();
    expect(screen.getByText(/Applies to the first read only/)).toBeTruthy();
  });
});
