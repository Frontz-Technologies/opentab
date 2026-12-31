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
import en from "../../messages/en.json";

const h = vi.hoisted(() => ({
  answer: vi.fn(async (_: object) => ({
    ok: true as const,
    data: { kind: "resolved" },
  })),
  error: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: h.error, success: vi.fn(), info: vi.fn() },
}));
vi.mock("@/app/(app)/documents/actions", () => ({
  resolveInboxFlag: h.answer,
}));
vi.mock("@/app/(app)/expenses/bill-actions", () => ({
  voidBillPayment: vi.fn(),
}));
vi.mock("@/app/(app)/documents/name-supplier", () => ({
  NameSupplier: () => null,
}));
vi.mock("@/app/(app)/documents/row-extras", () => ({
  RowExtras: () => null,
  hasRowExtras: () => false,
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({
  voidPayment: vi.fn(),
}));

const { ExceptionActions } =
  await import("@/app/(app)/documents/exception-actions");

const TEXT = "Keeps the payment of 10 March and voids the one of 15 March.";
const action = en.documents.action;

const VOIDS = { staysId: "p10", goesId: "p15", text: TEXT };
const confirmed = {
  flagId: "f1",
  action: "same_document",
  confirmed: { staysId: "p10", goesId: "p15" },
};

const card = (voids?: typeof VOIDS | null) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <ExceptionActions
      kind="open_flag"
      flagId="f1"
      buttons={["same_document"]}
      expenseId="b1"
      inboxItemId={null}
      draftBlockedBy={null}
      voids={voids}
    />
  </NextIntlClientProvider>
);

const show = (voids?: typeof VOIDS) => render(card(voids));

const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });

beforeEach(() => {
  h.answer.mockClear();
  h.error.mockClear();
});
afterEach(cleanup);

describe("Same document on a card", () => {
  it("asks before it voids a payment a person typed", async () => {
    show(VOIDS);

    await click(screen.getByRole("button", { name: action.sameDocument }));

    expect(h.answer).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain(TEXT);

    const buttons = screen.getAllByRole("button", {
      name: action.sameDocument,
    });
    await click(buttons[buttons.length - 1]);

    expect(h.answer).toHaveBeenCalledWith(confirmed);
  });

  it("merges in one click when no typed payment goes", async () => {
    show();

    await click(screen.getByRole("button", { name: action.sameDocument }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.answer).toHaveBeenCalledWith({
      flagId: "f1",
      action: "same_document",
    });
  });

  it("says the payments changed, not the amounts", async () => {
    h.answer.mockResolvedValueOnce({
      ok: true,
      data: { kind: "payments_changed" },
    });
    show();

    await click(screen.getByRole("button", { name: action.sameDocument }));

    expect(h.error).toHaveBeenCalledWith(
      "The payments changed. Check the card again.",
    );
  });

  const later = { staysId: "p1", goesId: "p2", text: "Other payments." };
  it.each([
    ["other payments", later],
    ["no payments", null],
  ])("keeps what it showed when a refresh brings %s", async (_, voids) => {
    const view = show(VOIDS);
    await click(screen.getByRole("button", { name: action.sameDocument }));

    view.rerender(card(voids));

    expect(screen.getByRole("dialog").textContent).toContain(TEXT);
    const buttons = screen.getAllByRole("button", {
      name: action.sameDocument,
    });
    await click(buttons[buttons.length - 1]);

    expect(h.answer).toHaveBeenCalledWith(confirmed);
  });
});
