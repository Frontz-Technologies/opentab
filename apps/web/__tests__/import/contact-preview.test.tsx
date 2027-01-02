// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";

const { previewContacts } = vi.hoisted(() => ({ previewContacts: vi.fn() }));
vi.mock("@/app/(app)/import/[entity]/actions", () => ({ previewContacts }));

import { ContactPreview } from "@/components/import/contact-preview";

const request = (skipped: number[]) => ({
  entityKey: "expenses",
  importId: "tmp",
  mapping: {},
  skippedByUser: skipped,
  createContacts: true,
  pricesIncludeTax: false,
  numberFormat: "us",
});
const shown = (skipped: number[]) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <ContactPreview request={request(skipped)} />
  </NextIntlClientProvider>
);
const answer = (name: string) => ({
  ok: true,
  data: {
    lines: [{ key: "contactPreviewNotLinked", values: { name } }],
    total: 3,
  },
});
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  previewContacts.mockReset();
});

describe("ContactPreview", () => {
  it("asks once for quick changes, and never shows an old answer", async () => {
    vi.useFakeTimers();
    previewContacts.mockResolvedValue(answer("Acme"));
    const view = render(shown([]));
    await wait(100);
    view.rerender(shown([2]));
    await wait(400);

    expect(previewContacts).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Acme will not be linked/)).toBeDefined();
    expect(screen.getByText("and 2 more")).toBeDefined();

    view.rerender(shown([3]));
    expect(screen.queryByText(/Acme/)).toBeNull();
  });

  it("says in one line that it failed", async () => {
    vi.useFakeTimers();
    previewContacts.mockRejectedValue(new Error("offline"));
    render(shown([]));
    await wait(400);

    expect(screen.getByText(/could not be checked/)).toBeDefined();
  });
});
