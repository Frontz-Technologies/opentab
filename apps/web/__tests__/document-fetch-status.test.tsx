// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

const { retry, refresh } = vi.hoisted(() => ({
  retry: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/expenses/[id]/pdf-fetch-actions", () => ({
  retryPdfFetchAction: retry,
}));

import { PdfFetchStatus } from "../app/(app)/expenses/[id]/pdf-fetch-status";

const wrap = (ui: React.ReactNode, messages: object = en, locale = "en") => (
  <NextIntlClientProvider locale={locale} messages={messages}>
    {ui}
  </NextIntlClientProvider>
);
const DOC = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  retry.mockReset();
  refresh.mockReset();
});

describe("PdfFetchStatus", () => {
  it.each([
    ["pending", "Fetching the PDF from the provider."],
    ["unavailable", "No PDF available from the provider."],
    ["blocked", "The provider link was not fetched."],
    ["failed", "Could not reach the provider after several tries."],
  ])("shows the text for %s", (state, text) => {
    render(wrap(<PdfFetchStatus documentId={DOC} state={state} canRetry />));
    expect(screen.getByRole("status").textContent).toBe(text);
  });

  it("shows nothing for fetched or skipped", () => {
    for (const state of ["fetched", "skipped"]) {
      const { container, unmount } = render(
        wrap(<PdfFetchStatus documentId={DOC} state={state} canRetry />),
      );
      expect(container.textContent).toBe("");
      unmount();
    }
  });

  it("no error styling for 'no PDF available'", () => {
    render(
      wrap(<PdfFetchStatus documentId={DOC} state="unavailable" canRetry />),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers Try again only for failed, and only to those who can", () => {
    const { unmount } = render(
      wrap(<PdfFetchStatus documentId={DOC} state="failed" canRetry={false} />),
    );
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    render(wrap(<PdfFetchStatus documentId={DOC} state="failed" canRetry />));
    expect(screen.getByRole("button").textContent).toBe("Try again");
  });

  it("retries and refreshes, or shows an error", async () => {
    retry.mockResolvedValueOnce({ success: true });
    render(wrap(<PdfFetchStatus documentId={DOC} state="failed" canRetry />));
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(retry).toHaveBeenCalledWith({ documentId: DOC });

    retry.mockResolvedValueOnce({ success: false });
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  });

  it("has the texts in Greek and Spanish", () => {
    render(
      wrap(
        <PdfFetchStatus documentId={DOC} state="blocked" canRetry />,
        el,
        "el",
      ),
    );
    expect(screen.getByRole("status").textContent).toBe(
      el.expenses.pdfFetchBlocked,
    );
    expect(es.expenses.pdfFetchFailed).toBeTruthy();
    expect(el.expenses.pdfFetchRetry).toBeTruthy();
  });
});
