// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import { NumberFormatProvider } from "../../components/providers/number-format-provider";
import type { ExceptionView, InboxDraft } from "@/lib/inbox";
import type { SaleDetail } from "@/app/(app)/invoices/sale-load";

const h = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect ${to}`);
  }),
  draft: vi.fn(),
  create: vi.fn(),
  link: vi.fn(),
  nameSupplier: vi.fn(),
  payOnDate: vi.fn(),
  voidPayment: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: h.redirect,
  notFound: () => {
    throw new Error("notFound");
  },
  useRouter: () => ({ push: h.push, refresh: h.refresh, back: vi.fn() }),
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
vi.mock("sonner", () => ({
  toast: { error: h.toastError, success: vi.fn(), info: vi.fn() },
}));
vi.mock("@/app/(app)/expenses/bill-actions", () => ({
  addDocumentFile: vi.fn(),
  createBill: vi.fn(),
  createBillFromInbox: h.create,
  linkInboxFile: h.link,
  nameRecordSupplier: h.nameSupplier,
  updateBill: h.payOnDate,
  createSupplierCredit: vi.fn(),
  checkBillMatch: vi.fn(async () => ({ ok: true, data: { match: null } })),
}));
vi.mock("@/app/(app)/documents/actions", () => ({}));
vi.mock("@/app/(app)/expenses/upload-actions", () => ({
  uploadReceipt: vi.fn(),
}));
vi.mock("@/app/(app)/expenses/bill-supplier-actions", () => ({
  findContactByTaxId: vi.fn(async () => ({
    ok: true,
    data: { contact: null },
  })),
  addSupplierContact: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({
  getSaleRate: vi.fn(),
  voidPayment: h.voidPayment,
}));
vi.mock("@/app/(app)/contacts/actions", () => ({ createContact: vi.fn() }));
vi.mock("@/lib/inbox", async (original) => ({
  ...(await original<typeof import("@/lib/inbox")>()),
  getInboxDraft: h.draft,
}));
vi.mock("@/lib/tenancy", async (original) => ({
  ...(await original<typeof import("@/lib/tenancy")>()),
  inOrg: async (_who: unknown, fn: (db: unknown) => unknown) => fn({}),
}));
vi.mock("@/lib/capabilities", () => ({ todayFor: () => "2026-12-30" }));
vi.mock("@/lib/web-context", () => ({ contextForWeb: async () => ({}) }));
vi.mock("@/app/(app)/expenses/new/load-credit-targets", () => ({
  loadCreditTargets: async () => [],
}));
vi.mock("@/app/(app)/expenses/new/load-form", () => ({
  loadFormLists: async () => ({
    contacts: [],
    groups: [],
    categories: [],
    baseCurrency: "EUR",
    defaultTaxRate: "24",
  }),
}));

const { SalePayments } =
  await import("@/app/(app)/documents/sale-detail-parts");
const { PaidQuestion } =
  await import("@/app/(app)/expenses/[id]/paid-question");
const { InboxBill } = await import("@/app/(app)/expenses/new/inbox-bill");
const { InboxList } = await import("@/app/(app)/inbox/inbox-list");

const wrap = (node: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <NumberFormatProvider value="us">{node}</NumberFormatProvider>
  </NextIntlClientProvider>
);
const click = (el: Element) => act(async () => fireEvent.click(el));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("how an expense was paid", () => {
  const paid = (origin: string, over: object = {}) =>
    ({
      id: "b1",
      status: "booked",
      currencyCode: "EUR",
      payments: [
        {
          paymentId: "p1",
          currencyCode: "EUR",
          paidOn: "2026-12-14",
          amount: "124.00",
          meansCode: null,
          reference: null,
          voidedAt: null,
          origin,
          proof: origin === "file" ? "<b>CASH</b> 130.00" : null,
          ...over,
        },
      ],
    }) as unknown as SaleDetail;
  const show = (sale: SaleDetail, canEdit: boolean) =>
    render(wrap(<SalePayments sale={sale} canWrite={canEdit} kind="bill" />));

  it("shows a file's words as plain text, and Undo to who may write", async () => {
    h.voidPayment.mockResolvedValue({ ok: true, data: {} });
    show(paid("file"), true);
    const source = screen.getByTestId("payment-source");
    expect(source.textContent).toContain(en.expenses.proof.file);
    expect(source.textContent).toContain("<b>CASH</b> 130.00");
    expect(source.querySelector("b")).toBeNull();

    await click(screen.getByTestId("payment-undo"));

    expect(confirm).toHaveBeenCalledWith(en.expenses.proof.undoConfirm);
    expect(h.voidPayment).toHaveBeenCalledWith({ id: "p1" });
  });

  it("gives a reader the source and no Undo", () => {
    show(paid("record"), false);
    expect(screen.getByTestId("payment-source").textContent).toContain(
      en.expenses.proof.record,
    );
    expect(screen.queryByTestId("payment-undo")).toBeNull();
  });

  it("calls a typed payment's button by its old name", () => {
    show(paid("manual"), true);
    expect(screen.queryByTestId("payment-undo")).toBeNull();
    expect(screen.getByText(en.saleActions.voidPayment)).toBeTruthy();
  });

  it("says that nothing pays an undone one again", () => {
    show(paid("file", { voidedAt: "2026-12-15" }), true);
    expect(screen.getByTestId("payment-source").textContent).toContain(
      en.expenses.proof.undone,
    );
    expect(screen.queryByTestId("payment-undo")).toBeNull();
  });
});

describe("Paid on the date of the document?", () => {
  it("pays on that date with one click", async () => {
    h.payOnDate.mockResolvedValue({ ok: true, data: {} });
    render(
      wrap(
        <PaidQuestion
          id="b1"
          version="3"
          date="2026-12-14"
          day="14 Dec 2026"
          quote="Total 124.00"
        />,
      ),
    );
    expect(screen.getByTestId("paid-question").textContent).toContain(
      "Paid on 14 Dec 2026?",
    );
    await click(screen.getByRole("button", { name: en.expenses.proof.askYes }));
    expect(h.payOnDate).toHaveBeenCalledWith({
      id: "b1",
      version: "3",
      paidOn: "2026-12-14",
    });
  });
});

describe("the bill form of an inbox file", () => {
  const draft = (over: Partial<InboxDraft> = {}): InboxDraft => ({
    id: "11111111-1111-4111-8111-111111111111",
    fileName: "scan.jpg",
    mimeType: "image/jpeg",
    storageKey: "o1/sources/scan.jpg",
    issueDate: "2026-12-14",
    number: "A 12",
    supplierName: "Acme",
    supplierTaxId: null,
    currency: "EUR",
    total: "124.00",
    totalUnchecked: false,
    quote: null,
    isReceipt: false,
    creditNote: false,
    ...over,
  });
  const open = async (found: InboxDraft | null, role = "owner") => {
    h.draft.mockResolvedValue(found);
    const session = {
      role,
      user: { id: "u1" },
      org: { id: "o1", defaultCurrency: "EUR", countryCode: "GR" },
    } as never;
    return render(
      wrap(
        await InboxBill({
          itemId: "11111111-1111-4111-8111-111111111111",
          session,
        }),
      ),
    );
  };
  const price = () =>
    screen.queryByRole("textbox", { name: "Unit price" }) as HTMLInputElement;

  it("shows the file beside the fields that were read", async () => {
    await open(draft());
    expect(screen.getByRole("img", { name: "scan.jpg" })).toBeTruthy();
    expect(price().value).toBe("124.00");
    expect(screen.getByDisplayValue("A 12")).toBeTruthy();
  });

  it("previews from our origin, and says so when that fails", async () => {
    await open(draft());
    const picture = screen.getByRole("img", { name: "scan.jpg" });
    expect(picture.getAttribute("src")).toBe(
      "/api/files/o1/sources/scan.jpg?preview=1",
    );
    await act(async () => fireEvent.error(picture));
    expect(screen.getByRole("status").textContent).toBe(
      en.expenses.inbox.noPreview,
    );
  });

  it.each([
    ["2026-12-30", 1],
    ["2027-01-05", 0],
  ])(
    "asks about payment on %s: %i, never for a day to come",
    async (day, n) => {
      await open(draft({ isReceipt: true, issueDate: day }));
      expect(screen.queryAllByTestId("paid-question")).toHaveLength(n);
    },
  );

  it("leaves the total of an unreadable file empty, never 0.00", async () => {
    await open(
      draft({ total: null, supplierName: null, number: null, issueDate: null }),
    );
    expect(screen.getByTestId("inbox-file")).toBeTruthy();
    expect(price()).toBeNull();
    expect(document.body.textContent).not.toContain("Please check the total");
  });

  it("asks to check the total of a half-read file", async () => {
    await open(draft({ totalUnchecked: true }));
    expect(screen.getByText(/Please check the total 124.00/)).toBeTruthy();
  });

  it("offers no form when the file is gone", async () => {
    await open(draft({ storageKey: null }));
    expect(screen.getByText(en.expenses.inbox.fileGone)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: en.expenses.inbox.uploadAgain }),
    ).toBeTruthy();
    expect(screen.queryByTestId("expense-save")).toBeNull();
  });

  it("opens the credit form with the file for a credit note", async () => {
    h.create.mockResolvedValue({
      ok: true,
      data: { kind: "saved", id: "c1" },
    });
    await open(draft({ creditNote: true, total: "62.00" }));
    expect(screen.getByText(en.expenses.inbox.creditNote)).toBeTruthy();
    expect(screen.getByRole("img", { name: "scan.jpg" })).toBeTruthy();

    await click(screen.getByRole("button", { name: "No VAT" }));
    await click(screen.getByTestId("expense-save"));

    expect(h.create).toHaveBeenCalledWith({
      inboxItemId: "11111111-1111-4111-8111-111111111111",
      supplierCredit: expect.anything(),
      isNew: false,
    });
    expect(h.push).toHaveBeenCalledWith("/expenses/c1");
  });

  it("sends a reader back to the inbox", async () => {
    await expect(open(draft(), "accountant")).rejects.toThrow(
      "redirect /inbox",
    );
    expect(h.draft).not.toHaveBeenCalled();
  });

  it("says why nothing was booked and stays on the form", async () => {
    h.create.mockResolvedValue({ ok: true, data: { kind: "busy" } });
    await open(draft());
    await click(screen.getByRole("button", { name: "No VAT" }));
    await click(screen.getByTestId("expense-save"));
    expect(screen.getByRole("alert").textContent).toContain(
      en.saleErrors.inboxBusy,
    );
    expect(h.push).not.toHaveBeenCalled();
  });

  it("drops the panel when the form changes, and offers no second bill of one item", async () => {
    h.create.mockResolvedValue({
      ok: true,
      data: { kind: "booked", id: "b9", own: true },
    });
    await open(draft());
    await click(screen.getByRole("button", { name: "No VAT" }));
    await click(screen.getByTestId("expense-save"));
    expect(
      screen.queryByRole("button", { name: en.expenses.match.separate }),
    ).toBeNull();
    // The item is booked: its file is on that expense already.
    expect(
      screen.queryByRole("button", { name: en.expenses.match.addFile }),
    ).toBeNull();

    await act(async () =>
      fireEvent.change(price(), { target: { value: "130.00" } }),
    );
    expect(screen.queryByTestId("inbox-booked")).toBeNull();
  });

  it("names the expense that has the purchase, and adds the file to it", async () => {
    h.create.mockResolvedValue({
      ok: true,
      data: {
        kind: "booked",
        id: "b9",
        bill: {
          number: "B 7",
          date: "2026-12-14",
          total: "124.00",
          currency: "EUR",
        },
      },
    });
    h.link.mockResolvedValue({ ok: true, data: { kind: "saved", id: "b9" } });
    await open(draft());

    await click(screen.getByRole("button", { name: "No VAT" }));
    await click(screen.getByTestId("expense-save"));
    expect(screen.getByTestId("inbox-booked").textContent).toContain(
      "B 7 · 2026-12-14 · 124.00 EUR",
    );
    await click(
      screen.getByRole("button", { name: en.expenses.match.addFile }),
    );

    expect(screen.getByTestId("inbox-booked")).toBeTruthy();
    expect(h.link).toHaveBeenCalledWith({
      inboxItemId: "11111111-1111-4111-8111-111111111111",
      billId: "b9",
    });
    expect(h.push).toHaveBeenCalledWith("/expenses/b9");
  });
});

describe("the inbox cards", () => {
  const row = (over: object) =>
    ({
      kind: "unprocessed_source_record",
      flagKind: null,
      flagDetail: null,
      flagId: null,
      inboxItemId: "i1",
      expenseId: null,
      invoiceId: null,
      creditNoteId: null,
      date: "2026-12-14",
      number: "A 12",
      counterparty: null,
      amount: "124.00",
      currency: "EUR",
      fileName: null,
      draftBlockedBy: null,
      readState: null,
      reviewReason: null,
      sourceChange: null,
      undo: null,
      buttons: [],
      target: { expenseId: null, invoiceId: null, creditNoteId: null },
      ...over,
    }) as unknown as ExceptionView;
  const nameless = row({ draftBlockedBy: "supplier_required" });
  const doubted = row({
    kind: "open_flag",
    flagKind: "payment_doubted",
    flagDetail: { quote: "Balance due 124.00" },
    flagId: "f1",
    buttons: ["mark_done"],
    undo: { paymentId: "p1", documentId: "b1" },
  });
  const list = (rows: ExceptionView[], canEdit: boolean) =>
    InboxList({
      rows,
      canEdit,
      numberFormat: undefined,
      suppliers: [{ id: "c1", name: "Acme" }],
    });

  it("gives a reader the words and no button", async () => {
    const box = document.createElement("div");
    box.innerHTML = renderToStaticMarkup(
      wrap(await list([nameless, doubted], false)),
    );
    expect(box.textContent).toContain(en.documents.todo.paymentDoubted);
    expect(box.textContent).toContain("Balance due 124.00");
    expect(box.querySelectorAll("button")).toHaveLength(0);
  });

  it("undoes a doubted payment after a question", async () => {
    h.voidPayment.mockResolvedValue({ ok: true, data: {} });
    render(wrap(await list([doubted], true)));

    await click(screen.getByTestId("card-undo-payment"));
    expect(screen.getByText(en.documents.action.undoBody)).toBeTruthy();
    await click(
      screen.getAllByRole("button", { name: en.documents.action.undo }).at(-1)!,
    );

    expect(h.voidPayment).toHaveBeenCalledWith({ id: "p1" });
    expect(
      screen.queryByRole("button", { name: en.documents.action.markDone }),
    ).toBeTruthy();
  });

  it("says why an Undo was refused, with the closed month", async () => {
    h.voidPayment.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_state",
        issues: [
          { path: "reason", message: "period_closed" },
          { path: "periodStart", message: "2026-12-01" },
          { path: "periodEnd", message: "2026-12-31" },
        ],
      },
    });
    render(wrap(await list([doubted], true)));

    await click(screen.getByTestId("card-undo-payment"));
    await click(
      screen.getAllByRole("button", { name: en.documents.action.undo }).at(-1)!,
    );

    expect(h.toastError).toHaveBeenCalledWith(
      expect.stringContaining("31/12/2026"),
    );
  });

  it("opens the form for a file nobody read", async () => {
    render(wrap(await list([row({ readState: "failed" })], true)));
    await click(
      screen.getByRole("button", { name: en.documents.action.createExpense }),
    );
    expect(h.push).toHaveBeenCalledWith("/expenses/new?inbox=i1");
  });

  it("offers naming the supplier on a flagged record too", async () => {
    const flagged = row({
      kind: "open_flag",
      flagKind: "possible_duplicate",
      flagId: "f2",
      draftBlockedBy: "supplier_required",
      buttons: ["not_duplicate"],
    });
    render(wrap(await list([flagged], true)));
    expect(screen.getByTestId("name-supplier")).toBeTruthy();
  });

  it("names the supplier, and shows a refusal in words", async () => {
    const words = en.documents.supplier;
    h.nameSupplier.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_state",
        issues: [
          { path: "reason", message: "period_closed" },
          { path: "periodStart", message: "2026-12-01" },
          { path: "periodEnd", message: "2026-12-31" },
        ],
      },
    });
    render(wrap(await list([nameless], true)));
    await click(screen.getByTestId("name-supplier"));
    // No country typed: the contact gets the organisation's.
    expect(screen.getAllByText("Same as your company").length).toBeGreaterThan(
      0,
    );

    await click(screen.getByTestId("name-supplier-save"));
    expect(screen.getByText(words.required)).toBeTruthy();
    expect(h.nameSupplier).not.toHaveBeenCalled();

    await act(async () =>
      fireEvent.change(screen.getByLabelText(words.name), {
        target: { value: "Acme" },
      }),
    );
    await click(screen.getByTestId("name-supplier-save"));

    expect(h.nameSupplier).toHaveBeenCalledWith({
      inboxItemId: "i1",
      name: "Acme",
    });
    expect(screen.getByRole("alert").textContent).toContain("31/12/2026");
  });

  it("drops the named expense when the supplier typed changes", async () => {
    const words = en.documents.supplier;
    h.nameSupplier.mockResolvedValue({
      ok: true,
      data: { kind: "booked", id: "b9" },
    });
    render(wrap(await list([nameless], true)));
    await click(screen.getByTestId("name-supplier"));
    const type = (value: string) =>
      act(async () =>
        fireEvent.change(screen.getByLabelText(words.name), {
          target: { value },
        }),
      );
    await type("Acme");
    await click(screen.getByTestId("name-supplier-save"));
    await type("Other");
    expect(screen.queryByRole("button", { name: words.separate })).toBeNull();
  });

  it("offers a separate expense when one has the purchase already", async () => {
    const words = en.documents.supplier;
    h.nameSupplier.mockResolvedValue({
      ok: true,
      data: { kind: "booked", id: "b9" },
    });
    render(wrap(await list([nameless], true)));
    await click(screen.getByTestId("name-supplier"));
    await act(async () =>
      fireEvent.change(screen.getByLabelText(words.name), {
        target: { value: "Acme" },
      }),
    );
    await click(screen.getByTestId("name-supplier-save"));
    await click(screen.getByRole("button", { name: words.separate }));

    expect(h.nameSupplier).toHaveBeenLastCalledWith({
      inboxItemId: "i1",
      name: "Acme",
      isNew: true,
    });
  });
});
