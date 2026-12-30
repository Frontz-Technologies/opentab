// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({
  push: vi.fn(),
  issue: vi.fn(),
  send: vi.fn(),
  cancel: vi.fn(),
  del: vi.fn(),
  rate: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({
  issueSale: h.issue,
  sendSale: h.send,
  cancelSale: h.cancel,
  deleteSale: h.del,
  restoreSale: vi.fn(),
  saleRate: h.rate,
  recordSalePayment: vi.fn(),
  voidSalePayment: vi.fn(),
  resolveSend: vi.fn(),
  cancelCopyAgain: vi.fn(),
}));

import { SaleActionsBar } from "@/app/(app)/invoices/[id]/sale-actions-bar";
import { restoreSale } from "@/app/(app)/invoices/sale-actions";
import type { SaleDetail } from "@/app/(app)/invoices/sale-load";

beforeEach(() => vi.stubGlobal("confirm", () => true));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ID = "11111111-1111-4111-8111-111111111111";
const CREDIT_TEXT =
  "Cancel the credit note first, then the invoice. A credit note received from the tax authority is cancelled in the program that issued it.";
const sale = (over: Record<string, unknown> = {}) =>
  ({
    id: ID,
    kind: "invoice",
    status: "issued",
    issuer: "opentab",
    sentAt: null,
    version: "4",
    currencyCode: "EUR",
    openBalance: "124.00",
    credited: "0.00",
    totals: { payableTotal: "124.00" },
    allowedActions: ["send", "record_payment", "void"],
    payments: [],
    submissions: [],
    notices: [],
    sendWaiting: false,
    ...over,
  }) as unknown as SaleDetail;

function bar(s: SaleDetail, canWrite = true, sends = false) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleActionsBar
        sale={s}
        canWrite={canWrite}
        baseCurrency="EUR"
        today="2026-12-26"
        sendsToTaxAuthority={sends}
      />
    </NextIntlClientProvider>,
  );
}
const labels = () => screen.queryAllByRole("button").map((b) => b.textContent);

describe("the buttons of an invoice", () => {
  it("offers a writer send, payment, cancel and credit note on an issued invoice", () => {
    bar(sale());
    expect(labels()).toEqual([
      "Send Invoice",
      "Record payment",
      "Cancel Invoice",
      "Issue Credit Note",
    ]);
  });

  it("offers a reader and an accountant nothing", () => {
    bar(sale(), false);
    expect(labels()).toEqual([]);
  });

  it("offers a draft issue and delete, and issues at the version it read", () => {
    bar(sale({ status: "draft", allowedActions: ["issue", "delete"] }));
    expect(labels()).toEqual(["Publish", "Delete"]);
    h.issue.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByText("Publish"));
    expect(h.issue).toHaveBeenCalledWith({
      id: ID,
      version: "4",
      kind: "invoice",
    });
  });

  it("offers a document issued elsewhere only the payment", () => {
    bar(
      sale({
        issuer: "external",
        allowedActions: ["send", "record_payment", "void"],
      }),
    );
    expect(labels()).toEqual(["Record payment"]);
  });

  it("hides send while a send waits or its result is unclear", () => {
    bar(sale({ sendWaiting: true, sentAt: "2026-12-01T00:00:00Z" }));
    expect(labels()).not.toContain("Send Invoice");
    cleanup();
    bar(
      sale({
        sentAt: "2026-12-01T00:00:00Z",
        submissions: [
          {
            integration: "mydata",
            current: true,
            status: "failed",
            unclear: true,
          },
        ],
      }),
    );
    expect(labels()).not.toContain("Send Invoice");
  });

  it("says to cancel the payment first and hides Cancel", () => {
    bar(
      sale({
        allowedActions: ["record_payment"],
        payments: [{ paymentId: "p1", voidedAt: null }],
      }),
    );
    expect(labels()).not.toContain("Cancel Invoice");
    expect(
      screen.getByText("Cancel the payment first, then the invoice."),
    ).toBeTruthy();
  });

  it("says to cancel the credit note first and hides Cancel", () => {
    bar(
      sale({
        credited: "62.00",
        openBalance: "62.00",
        allowedActions: ["send", "record_payment"],
      }),
    );
    expect(labels()).not.toContain("Cancel Invoice");
    expect(screen.getByText(CREDIT_TEXT)).toBeTruthy();
  });

  it("says to cancel the credit note first with no credited amount and no Cancel button", () => {
    bar(
      sale({
        credited: "0.00",
        allowedActions: ["send", "record_payment"],
      }),
    );
    expect(labels()).not.toContain("Cancel Invoice");
    expect(screen.getByText(CREDIT_TEXT)).toBeTruthy();
  });

  it("prefers the payment text over the credit note text", () => {
    bar(
      sale({
        credited: "62.00",
        openBalance: "62.00",
        allowedActions: ["send", "record_payment"],
        payments: [{ paymentId: "p1", voidedAt: null }],
      }),
    );
    expect(
      screen.getByText("Cancel the payment first, then the invoice."),
    ).toBeTruthy();
    expect(screen.queryByText(CREDIT_TEXT)).toBeNull();
  });

  it("says nothing when a credit does not block the cancel", () => {
    bar(
      sale({
        credited: "0.00",
        allowedActions: ["send", "record_payment", "void"],
      }),
    );
    expect(labels()).toContain("Cancel Invoice");
    expect(
      screen.queryByText("Cancel the payment first, then the invoice."),
    ).toBeNull();
    expect(screen.queryByText(CREDIT_TEXT)).toBeNull();
  });

  it("offers a credit note instead when the authority holds a valid copy", () => {
    const copy = { integration: "mydata", current: true, status: "confirmed" };
    bar(sale({ submissions: [copy] }));
    fireEvent.click(screen.getByText("Cancel Invoice"));
    fireEvent.click(screen.getByText("Issue a credit note instead"));
    expect(h.push).toHaveBeenCalledWith(`/credit-notes/new?invoiceId=${ID}`);
  });

  it("does not offer it without such a copy", () => {
    bar(sale());
    fireEvent.click(screen.getByText("Cancel Invoice"));
    expect(screen.queryByText("Issue a credit note instead")).toBeNull();
  });
});

describe("the buttons of a credit note", () => {
  const credit = (over: Record<string, unknown> = {}) =>
    sale({ kind: "credit_note", ...over });

  it("offers an issued one no credit note and no payment, only cancel", () => {
    bar(credit({ allowedActions: ["send", "void"] }));
    expect(labels()).toContain("Send");
    expect(labels()).not.toContain("Send Invoice");
    expect(labels()).not.toContain("Issue Credit Note");
    expect(labels()).not.toContain("Record payment");
    expect(labels()).toContain("Cancel");
  });

  it("cancels it with the kind and deletes a draft there", async () => {
    h.cancel.mockResolvedValue({ ok: true });
    bar(credit({ allowedActions: ["send", "void"] }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(h.cancel).toHaveBeenCalledWith({
      id: ID,
      version: "4",
      kind: "credit_note",
    });

    cleanup();
    h.del.mockResolvedValue({ ok: true });
    bar(credit({ status: "draft", allowedActions: ["delete"] }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(h.del).toHaveBeenCalledWith({
      id: ID,
      version: "4",
      kind: "credit_note",
    });
    await vi.waitFor(() =>
      expect(h.push).toHaveBeenCalledWith("/credit-notes"),
    );
  });

  it("sends an issued one with its kind and its own queued text", async () => {
    h.send.mockResolvedValue({ ok: true });
    bar(credit({ allowedActions: ["send", "void"] }), true, true);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(h.send).toHaveBeenCalledWith({
      id: ID,
      version: "4",
      kind: "credit_note",
    });
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(en.creditNotes.sendQueued),
    );
  });

  it("deletes a draft with the credit note text and undoes it with its kind", async () => {
    h.del.mockResolvedValue({ ok: true });
    vi.mocked(restoreSale).mockResolvedValue({ ok: true });
    bar(credit({ status: "draft", allowedActions: ["delete"] }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(en.creditNotes.deleted, {
        action: { label: en.saleActions.undo, onClick: expect.any(Function) },
      }),
    );
    const calls = vi.mocked(toast.success).mock.calls;
    const options = calls.at(-1)![1] as unknown as {
      action: { onClick: () => void };
    };
    act(() => options.action.onClick());
    await vi.waitFor(() =>
      expect(restoreSale).toHaveBeenCalledWith({
        id: ID,
        kind: "credit_note",
      }),
    );
    expect(h.push).toHaveBeenCalledWith(`/credit-notes/${ID}`);
  });

  it("keeps a confirmed copy at myDATA and offers no credit note instead", () => {
    bar(
      credit({
        allowedActions: ["send", "void"],
        submissions: [
          { integration: "mydata", current: true, status: "confirmed" },
        ],
      }),
      true,
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByText(
        "Cancel this credit note here? It stays valid at myDATA, where it was already confirmed. Cancel it there too.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Issue a credit note instead")).toBeNull();
  });

  it("offers a reader nothing", () => {
    bar(credit(), false);
    expect(labels()).toEqual([]);
  });
});

describe("the credit note button of an invoice", () => {
  it("blocks at the last creditable cents", () => {
    bar(sale({ totals: { payableTotal: "248.00" }, credited: "247.95" }));
    expect(labels()).not.toContain("Issue Credit Note");
    cleanup();
    bar(sale({ totals: { payableTotal: "248.00" }, credited: "247.94" }));
    expect(labels()).toContain("Issue Credit Note");
  });
});

describe("the toast of the send button", () => {
  it.each([
    [
      "invoice",
      "Send Invoice",
      true,
      "The invoice is being sent to the tax authority.",
    ],
    ["invoice", "Send Invoice", false, "The invoice is marked as sent."],
    [
      "credit_note",
      "Send",
      true,
      "The credit note is being sent to the tax authority.",
    ],
    ["credit_note", "Send", false, "The credit note is marked as sent."],
  ])(
    "toasts the %s case with sendsToTaxAuthority %s",
    async (kind, label, sends, text) => {
      h.send.mockResolvedValue({ ok: true });
      bar(sale({ kind, allowedActions: ["send", "void"] }), true, sends);
      fireEvent.click(screen.getByRole("button", { name: label }));
      await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith(text));
    },
  );
});

describe("the payment dialog", () => {
  const open = () => {
    bar(sale({ openBalance: "74.00" }));
    fireEvent.click(screen.getByText("Record payment"));
  };
  const field = (label: string) =>
    screen.getByLabelText(label) as HTMLInputElement;

  it("fills in the open amount and the day, both editable", () => {
    open();
    expect(field("Amount").value).toBe("74.00");
    expect(field("Payment date").value).toBe("2026-12-26");
    fireEvent.change(field("Amount"), { target: { value: "50.00" } });
    expect(field("Amount").value).toBe("50.00");
  });

  it.each([
    ["", "Enter an amount"],
    ["0", "must be above 0"],
    ["12,5,0", "Enter an amount"],
    ["1.234", "Enter an amount"],
    ["74.01", "Only 74.00 EUR is still open."],
  ])("refuses %j with a text and keeps the fields", async (value, text) => {
    open();
    fireEvent.change(field("Amount"), { target: { value } });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Record payment",
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(text);
    expect(field("Amount").value).toBe(value);
    expect(field("Payment date").value).toBe("2026-12-26");
  });
});

describe("a cancel refused because the invoice changed elsewhere", () => {
  it("closes the dialog", async () => {
    h.cancel.mockResolvedValue({ ok: false, key: "changedElsewhere" });
    bar(sale());
    fireEvent.click(screen.getByRole("button", { name: "Cancel Invoice" }));
    const dialog = screen.getByRole("dialog");
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Cancel Invoice" }),
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toast.error).toHaveBeenCalledWith(
      en.saleErrors.changedElsewhereShown,
    );
  });
});
