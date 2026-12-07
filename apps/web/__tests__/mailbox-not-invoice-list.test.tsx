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

const { importNotInvoiceFile } = vi.hoisted(() => ({
  importNotInvoiceFile: vi.fn(),
}));
vi.mock("@/app/(app)/settings/integrations/mailbox/control-actions", () => ({
  importNotInvoiceFile,
  readMailboxNow: vi.fn(),
  rereadMailboxFolder: vi.fn(),
  setMailboxEnabled: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { NotInvoiceList } from "../app/(app)/settings/integrations/mailbox/not-invoice-list";

const files = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    fileName: "<b>offer</b>.pdf",
    fetchedAt: new Date("2031-06-12T10:00:00Z"),
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    fileName: null,
    fetchedAt: null,
  },
];

const show = () =>
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <NotInvoiceList files={files} />
    </NextIntlClientProvider>,
  );

afterEach(cleanup);

describe("NotInvoiceList", () => {
  it("shows names as plain text and nothing when the list is empty", () => {
    const { container } = show();
    expect(screen.getByText(/<b>offer<\/b>\.pdf, Jun 12, 2031/)).toBeTruthy();
    expect(screen.getByText("Unnamed file")).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
    cleanup();
    const empty = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <NotInvoiceList files={[]} />
      </NextIntlClientProvider>,
    );
    expect(empty.container.textContent).toBe("");
  });

  it("imports one file and drops it from the list, also when it was already gone", async () => {
    importNotInvoiceFile
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, code: "not_found" });
    show();
    const buttons = screen.getAllByRole("button", { name: "Import anyway" });
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(screen.queryByText(/offer/)).toBeNull());
    expect(importNotInvoiceFile).toHaveBeenCalledWith({
      inboundDocumentId: files[0].id,
    });
    // The remaining button is disabled until the first import settles.
    const next = await screen.findByRole("button", { name: "Import anyway" });
    await waitFor(() =>
      expect((next as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(next);
    await waitFor(() => expect(screen.queryByText("Unnamed file")).toBeNull());
  });
});
