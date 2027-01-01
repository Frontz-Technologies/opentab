// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import { NumberFormatProvider } from "../../components/providers/number-format-provider";
import { storedBill } from "./bill-detail-fixture";
import type { BillDetail } from "@/app/(app)/expenses/[id]/bill-load";

const h = vi.hoisted(() => ({
  bill: null as unknown,
  locked: false,
  mismatch: false,
  role: "owner",
  asks: null as null | { quote: string | null },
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
    getFormatter: async () => ({ dateTime: (d: Date) => d.toISOString() }),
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
    role: h.role,
    user: { id: "u1" },
    org: { id: "o1", defaultCurrency: "EUR", countryCode: "GR" },
  }),
}));
vi.mock("@/lib/capabilities", () => ({ todayFor: () => "2026-12-30" }));
vi.mock("@/lib/web-context", () => ({ contextForWeb: async () => ({}) }));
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
    mismatch: h.mismatch,
    asks: h.asks,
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
  voidBill: h.remove,
  voidSupplierCredit: h.remove,
  recordBillPayment: vi.fn(),
}));

// Server parts are async: the page is resolved by awaiting each of them.
vi.mock("@/app/(app)/expenses/[id]/bill-credit-links", () => ({
  BillCreditLinks: () => null,
}));
vi.mock("@/app/(app)/expenses/[id]/save-supplier-banner", () => ({
  SaveSupplierBanner: () => <button>keep supplier</button>,
}));
vi.mock("@/app/(app)/documents/category-picker", () => ({
  CategoryPicker: () => <button>pick category</button>,
}));
vi.mock("@/app/(app)/expenses/[id]/bill-files", () => ({
  BillFiles: () => null,
}));

const { ExpenseActions } =
  await import("@/app/(app)/expenses/[id]/expense-actions");
const { BillNotices } = await import("@/app/(app)/expenses/[id]/bill-facts");

const { default: ExpensePage } = await import("@/app/(app)/expenses/[id]/page");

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
});

describe("the expense page", () => {
  const page = async () => {
    const stream = await renderToReadableStream(
      wrap(await ExpensePage({ params: Promise.resolve({ id: "b1" }) })),
    );
    await stream.allReady;
    const box = document.createElement("div");
    box.innerHTML = await new Response(stream).text();
    return box;
  };
  const stored = (over: Partial<BillDetail> = {}) =>
    storedBill({
      paymentState: "unpaid",
      payments: [],
      links: [],
      ...over,
    } as never);

  beforeEach(() => {
    h.role = "owner";
    h.locked = false;
    h.asks = null;
    h.bill = stored();
  });

  it("shows the state and what an owner may do", async () => {
    const out = (await page()).textContent;
    expect(out).toContain(en.expenses.state.unpaid);
    expect(out).toContain(en.saleActions.recordPayment);
    expect(out).toContain(en.expenses.delete);
    expect(out).toContain("keep supplier");
  });

  it("gives a reader no action", async () => {
    h.role = "accountant";
    const out = (await page()).textContent;
    expect(out).toContain(en.expenses.state.unpaid);
    expect(out).not.toContain(en.saleActions.recordPayment);
    expect(out).not.toContain(en.expenses.delete);
    expect(out).not.toContain("keep supplier");
  });

  it("says credited, and offers no payment when the books allow none", async () => {
    h.bill = stored({
      paymentState: "credited",
      openBalance: "0.00",
      credited: "124.00",
      allowedActions: [],
    });
    const out = (await page()).textContent;
    expect(out).toContain(en.expenses.state.credited);
    expect(out).not.toContain(en.saleActions.recordPayment);
  });

  it.each([
    ["owner", 1],
    ["accountant", 0],
  ])("asks an %s about a receipt without proof: %i", async (role, asked) => {
    h.role = role;
    h.asks = { quote: null };
    const box = await page();
    expect(box.querySelectorAll('[data-testid="paid-question"]')).toHaveLength(
      asked,
    );
  });

  it("changes nothing on a deleted one", async () => {
    h.bill = stored({ status: "void", allowedActions: [] });
    const box = await page();
    const out = box.textContent;
    expect(out).toContain(en.expenses.state.void);
    expect(box.querySelectorAll("button")).toHaveLength(0);
  });
});
