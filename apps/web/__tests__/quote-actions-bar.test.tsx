// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  send: vi.fn(),
  accept: vi.fn(),
  reject: vi.fn(),
  del: vi.fn(),
  convert: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, refresh: h.refresh }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({
  sendQuote: h.send,
  acceptQuote: h.accept,
  rejectQuote: h.reject,
  deleteQuote: h.del,
  convertQuote: h.convert,
  restoreQuote: vi.fn(),
  restoreInvoice: h.restore,
}));

import { QuoteActionsBar } from "@/app/(app)/quotes/[id]/quote-actions-bar";
import type { SaleDetail } from "@/app/(app)/invoices/sale-load";

beforeEach(() => vi.stubGlobal("confirm", () => true));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ID = "11111111-1111-4111-8111-111111111111";
const INV = "22222222-2222-4222-8222-222222222222";
const quote = (over: Record<string, unknown> = {}) =>
  ({
    id: ID,
    kind: "quote",
    status: "draft",
    version: "4",
    allowedActions: ["send", "delete"],
    links: [],
    ...over,
  }) as unknown as SaleDetail;

function bar(s: SaleDetail, canWrite = true) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <QuoteActionsBar sale={s} canWrite={canWrite} />
    </NextIntlClientProvider>,
  );
}
const labels = () => screen.queryAllByRole("button").map((b) => b.textContent);

describe("the buttons of a quote", () => {
  it("offers a draft send and delete at the version it read", () => {
    h.send.mockResolvedValue({ ok: true });
    bar(quote());
    expect(labels()).toEqual(["Send Quote", "Delete"]);
    fireEvent.click(screen.getByRole("button", { name: "Send Quote" }));
    expect(h.send).toHaveBeenCalledWith({ id: ID, version: "4" });
  });

  it("offers a sent quote accept and reject", () => {
    bar(quote({ status: "sent", allowedActions: ["accept", "reject"] }));
    expect(labels()).toEqual(["Accept", "Reject"]);
  });

  it("offers an accepted quote only convert", () => {
    bar(quote({ status: "accepted", allowedActions: ["convert"] }));
    expect(labels()).toEqual(["Convert to Invoice"]);
  });

  it("offers a reader nothing", () => {
    bar(
      quote({ allowedActions: ["send", "accept", "reject", "delete"] }),
      false,
    );
    expect(labels()).toEqual([]);
  });

  it("converts to the invoice and opens it", async () => {
    h.convert.mockResolvedValue({ ok: true, data: { invoiceId: INV } });
    bar(quote({ status: "accepted", allowedActions: ["convert"] }));
    fireEvent.click(screen.getByText("Convert to Invoice"));
    expect(h.convert).toHaveBeenCalledWith({ id: ID, version: "4" });
    await vi.waitFor(() =>
      expect(h.push).toHaveBeenCalledWith(`/invoices/${INV}`),
    );
  });

  it("offers restore on a page read before the invoice was made and deleted", async () => {
    h.convert.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_state",
        message: "",
        issues: [
          { path: "reason", message: "replayed_deleted" },
          { path: "documentId", message: INV },
        ],
      },
    });
    bar(quote({ status: "accepted", allowedActions: ["convert"] }));
    fireEvent.click(screen.getByText("Convert to Invoice"));
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(en.quotes.convertedDeleted, {
        action: {
          label: en.saleActions.restore,
          onClick: expect.any(Function),
        },
      }),
    );
    expect(h.push).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(h.refresh).toHaveBeenCalled());
  });

  it("shows the invoice link of a converted quote", () => {
    bar(
      quote({
        status: "converted",
        allowedActions: [],
        links: [
          { type: "converted_from", direction: "to", documentId: INV },
          { type: "converted_from", direction: "from", documentId: ID },
        ],
      }),
    );
    const link = screen.getByRole("link", { name: en.saleForm.openInvoice });
    expect(link.getAttribute("href")).toBe(`/invoices/${INV}`);
    expect(labels()).toEqual([]);
  });

  it("offers to restore the deleted invoice of a converted quote, not a link", async () => {
    h.restore.mockResolvedValue({ ok: true });
    bar(
      quote({
        status: "converted",
        allowedActions: [],
        links: [
          {
            type: "converted_from",
            direction: "to",
            documentId: INV,
            deletedAt: "2026-03-12T10:00:00.000Z",
          },
        ],
      }),
    );
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: en.quotes.restoreInvoice }),
    );
    expect(h.restore).toHaveBeenCalledWith({ id: INV });
    await vi.waitFor(() =>
      expect(h.push).toHaveBeenCalledWith(`/invoices/${INV}`),
    );
  });

  it("reloads the page when another tab already restored the invoice", async () => {
    h.restore.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "" },
    });
    bar(
      quote({
        status: "converted",
        allowedActions: [],
        links: [
          {
            type: "converted_from",
            direction: "to",
            documentId: INV,
            deletedAt: "2026-12-30T10:00:00.000Z",
          },
        ],
      }),
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: en.quotes.restoreInvoice }),
      );
    });
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.push).not.toHaveBeenCalled();
  });

  it("offers a reader neither the link nor the restore of a deleted invoice", () => {
    const link = {
      type: "converted_from",
      direction: "to",
      documentId: INV,
      deletedAt: "2026-03-12T10:00:00.000Z",
    };
    bar(
      quote({ status: "converted", allowedActions: [], links: [link] }),
      false,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(labels()).toEqual([]);
  });
});
