// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import { NumberFormatProvider } from "../../components/providers/number-format-provider";
import type { BillDetail } from "@/app/(app)/expenses/[id]/bill-load";

const h = vi.hoisted(() => ({
  bill: null as unknown,
  locked: false,
  remove: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const messages = (await import("../../messages/en.json")).default;
  return {
    getTranslations: async (namespace: string) =>
      createTranslator({
        locale: "en",
        messages: messages as never,
        namespace: namespace as never,
      }),
  };
});
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    role: "owner",
    user: { id: "u1" },
    org: { id: "o1", defaultCurrency: "EUR", countryCode: "GR" },
  }),
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({}),
  todayFor: () => "2026-12-30",
}));
vi.mock("@/lib/tenancy", () => ({
  inOrg: async () => ({
    files: [
      {
        fileId: "f1",
        name: "receipt.pdf",
        size: 2048,
        storageKey: "o1/files/abc.pdf",
        provenance: "manual",
      },
    ],
    locked: h.locked,
  }),
}));
vi.mock("@/app/(app)/expenses/active-categories", () => ({
  activeCategories: async () => [{ id: "c1", name: "Rent" }],
}));
vi.mock("@/app/(app)/expenses/[id]/bill-load", () => ({
  loadBill: async () => h.bill,
}));
vi.mock("@/app/(app)/expenses/[id]/expense-pdf-status", () => ({
  ExpensePdfStatus: () => null,
}));
vi.mock("@/app/(app)/expenses/bill-actions", () => ({
  deleteExpenseDocument: h.remove,
  recordBillPayment: vi.fn(),
  voidBillPayment: vi.fn(),
}));

// Server parts are async: the page is resolved by awaiting each of them.
vi.mock("@/app/(app)/expenses/[id]/bill-files", () => ({
  BillFiles: () => null,
}));

const { ExpenseActions } =
  await import("@/app/(app)/expenses/[id]/expense-actions");
const { BillNotices } = await import("@/app/(app)/expenses/[id]/bill-facts");

const bill = (over: Partial<BillDetail> = {}) =>
  ({
    id: "b1",
    kind: "bill",
    status: "booked",
    currencyCode: "EUR",
    credited: "0.00",
    notices: [],
    totals: { paidTotal: "0.00", payableTotal: "124.00" },
    ...over,
  }) as BillDetail;

const wrap = (node: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <NumberFormatProvider value="eu">{node}</NumberFormatProvider>
  </NextIntlClientProvider>
);
const html = async (props: Parameters<typeof BillNotices>[0]) =>
  renderToStaticMarkup(wrap(await BillNotices(props)));

beforeEach(() => {
  h.remove.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("what the expense page says", () => {
  it("says what the supplier owes back after a credit on a paid bill", async () => {
    const out = await html({
      bill: bill({
        credited: "62.00",
        totals: { paidTotal: "124.00", payableTotal: "124.00" },
      } as Partial<BillDetail>),
      locked: false,
      mismatch: false,
    });
    expect(out).toContain("62,00");
    expect(out).toContain("to come back from the supplier");
  });

  it("says why a total is locked, and that a void one counts nowhere", async () => {
    expect(
      await html({ bill: bill(), locked: true, mismatch: false }),
    ).toContain(en.expenses.totalLocked);
    const gone = await html({
      bill: bill({ status: "void" }),
      locked: true,
      mismatch: false,
    });
    expect(gone).toContain(en.expenses.voidedNote);
    expect(gone).not.toContain(en.expenses.totalLocked);
  });

  it("shows the facts to tell, and nothing on a plain unpaid bill", async () => {
    expect(await html({ bill: bill(), locked: false, mismatch: false })).toBe(
      "",
    );
    const out = await html({
      bill: bill({ notices: ["credit_partly_unlinked", "unknown_word"] }),
      locked: false,
      mismatch: false,
    });
    expect(out).toContain(en.expenses.notice.credit_partly_unlinked);
    expect(out).not.toContain("unknown_word");
  });
});

describe("delete on the expense page", () => {
  const actions = (paid: boolean) => (
    <ExpenseActions
      id="b1"
      kind="bill"
      paid={paid}
      canRecordPayment={!paid}
      openBalance={paid ? "0.00" : "124.00"}
      currencyCode="EUR"
      baseCurrency="EUR"
      today="2026-12-30"
    />
  );

  it.each([
    [true, en.expenses.deletePaidConfirm],
    [false, en.expenses.deleteConfirm],
  ])("asks once (paid: %s)", async (paid, question) => {
    const ask = vi.fn(() => true);
    vi.stubGlobal("confirm", ask);
    render(wrap(actions(paid)));
    fireEvent.click(screen.getByText(en.expenses.delete));
    expect(ask.mock.calls).toEqual([[question]]);
    await vi.waitFor(() =>
      expect(h.remove).toHaveBeenCalledWith({
        id: "b1",
        kind: "bill",
        withPayment: paid,
      }),
    );
  });

  it("does nothing when the question is declined", () => {
    vi.stubGlobal("confirm", () => false);
    render(wrap(actions(true)));
    fireEvent.click(screen.getByText(en.expenses.delete));
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("offers a payment only while something is open", () => {
    render(wrap(actions(true)));
    expect(screen.queryByText(en.saleActions.recordPayment)).toBeNull();
  });
});
