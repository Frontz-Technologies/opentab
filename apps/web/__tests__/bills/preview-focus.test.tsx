// @vitest-environment jsdom
/**
 * Chrome's PDF viewer takes the focus when its copy of the file finishes
 * loading, seconds later: what the person types then is lost. The field they
 * are in gets the focus back.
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

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(new ArrayBuffer(8))),
  );
  URL.createObjectURL = vi.fn(() => "blob:copy");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <input aria-label="Supplier" />
      <button type="button">Save</button>
      <InboxFile name="scan.pdf" mimeType="application/pdf" href="/f.pdf" />
    </NextIntlClientProvider>,
  );
  const frame = await screen.findByTitle("scan.pdf");
  return { frame, field: screen.getByLabelText("Supplier") };
}

/** What the browser does when the frame takes the focus. */
const takeFocus = (frame: HTMLElement) => {
  vi.useFakeTimers();
  act(() => {
    frame.focus();
    window.dispatchEvent(new Event("blur"));
    vi.runAllTimers();
  });
  vi.useRealTimers();
};

describe("the file beside the form", () => {
  it("gives the focus back to the field the person is typing in", async () => {
    const { frame, field } = await open();
    field.focus();

    takeFocus(frame);

    expect(document.activeElement).toBe(field);
  });

  it("keeps the focus when the person tabs into it", async () => {
    const { frame, field } = await open();
    field.focus();
    fireEvent.keyDown(field, { key: "Tab" });

    takeFocus(frame);

    expect(document.activeElement).toBe(frame);
  });

  it("keeps the focus when the pointer is on it", async () => {
    const { frame, field } = await open();
    field.focus();
    frame.matches = (selector) => selector === ":hover";

    takeFocus(frame);

    expect(document.activeElement).toBe(frame);
  });

  it("leaves the focus alone when no field was being typed in", async () => {
    const { frame } = await open();
    screen.getByRole("button", { name: "Save" }).focus();

    takeFocus(frame);

    expect(document.activeElement).toBe(frame);
  });
});
