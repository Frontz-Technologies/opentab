// @vitest-environment jsdom
/**
 * The file beside the form. Chrome's PDF viewer takes the focus when it loads,
 * so a PDF is shown only when the person asks for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import { InboxFile } from "@/app/(app)/expenses/new/inbox-file";

const fetched = vi.fn(async () => new Response(new ArrayBuffer(8)));
const show = en.expenses.inbox.showFile;

beforeEach(() => {
  fetched.mockClear();
  vi.stubGlobal("fetch", fetched);
  URL.createObjectURL = vi.fn(() => "blob:copy");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = (name: string, mimeType: string) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <InboxFile name={name} mimeType={mimeType} href="/f" />
    </NextIntlClientProvider>,
  );

const ask = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: show }));
  });

describe("the file beside the form", () => {
  it("mounts no frame and fetches nothing for a PDF until asked", () => {
    open("scan.pdf", "application/pdf");

    expect(screen.getByRole("button", { name: show })).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: en.expenses.inbox.openFile })
        .getAttribute("href"),
    ).toBe("/f");
    expect(screen.queryByTitle("scan.pdf")).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("shows the PDF on the button, the focus moving to where it appears", async () => {
    open("scan.pdf", "application/pdf");

    await ask();

    const frame = await screen.findByTitle("scan.pdf");
    expect(fetched).toHaveBeenCalledWith("/f?preview=1");
    expect(screen.queryByRole("button", { name: show })).toBeNull();
    const box = screen.getByRole("group", { name: "scan.pdf" });
    expect(box.contains(frame)).toBe(true);
    expect(document.activeElement).toBe(box);
  });

  it("says so when the PDF cannot be fetched", async () => {
    fetched.mockResolvedValueOnce(new Response(null, { status: 404 }));
    open("scan.pdf", "application/pdf");

    await ask();

    expect((await screen.findByRole("status")).textContent).toBe(
      en.expenses.inbox.noPreview,
    );
  });

  it("shows an image at once", () => {
    open("scan.jpg", "image/jpeg");

    expect(screen.getByRole("img", { name: "scan.jpg" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: show })).toBeNull();
  });
});
