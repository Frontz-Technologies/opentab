import { beforeEach, describe, expect, it, vi } from "vitest";
import { billFormSchema, type BillFormValues } from "@/lib/entities";

// What the expense form checks and sends; the capabilities' own rules are
// tested with them.

const h = vi.hoisted(() => ({
  checkBillMatch: vi.fn(),
  createBill: vi.fn(),
  createBillFromInbox: vi.fn(),
  createSupplierCredit: vi.fn(),
  updateBill: vi.fn(),
  updateSupplierCredit: vi.fn(),
}));

vi.mock("@/app/(app)/expenses/bill-actions", () => h);

const { sendBill } = await import("@/app/(app)/expenses/new/bill-save");

const ID = "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11";
const INBOX = "7c4a1d2e-9b60-4f77-8d21-0e3a5c7b9d44";
const form = (over: Partial<BillFormValues> = {}): BillFormValues => ({
  contactId: null,
  supplierName: "Acme",
  supplierTaxId: "",
  number: "",
  issueDate: "2026-12-14",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  categoryId: null,
  notes: "",
  internalNotes: "",
  paidOn: null,
  attemptId: "0b9e0c57-52c4-4a55-9a5a-0f2f4b6d1c22",
  amountsMode: "recorded",
  lines: [
    {
      name: "Goods",
      quantity: "1",
      unitPrice: "100",
      netAmount: "100.00",
      vatAmount: "24.00",
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
  ...over,
});
const target = { baseCurrency: "EUR", separate: false };
const edit = { id: ID, kind: "bill" as const, version: "1", opened: form() };

const noCall = () => {
  for (const fn of Object.values(h)) expect(fn).not.toHaveBeenCalled();
};

beforeEach(() => {
  for (const fn of Object.values(h)) {
    fn.mockReset().mockResolvedValue({ ok: true, data: { id: ID } });
  }
  h.checkBillMatch.mockResolvedValue({ ok: true, data: { match: null } });
});

describe("saving an expense", () => {
  it("refuses a printed total the lines do not add up to, new and edited", async () => {
    const wrong = form({ totalAsPrinted: "130.00" });
    const answer = { ok: false, key: "statedTotal", field: "totalAsPrinted" };
    expect(await sendBill(wrong, target)).toEqual(answer);
    expect(await sendBill(wrong, { ...target, edit })).toEqual(answer);
    noCall();
  });

  it("creates with a fitting total and passes on that an earlier save stands", async () => {
    const stood = { ok: true, data: { id: ID, replayed: true } };
    h.createBill.mockResolvedValue(stood);
    expect(await sendBill(form({ totalAsPrinted: "124.00" }), target)).toEqual(
      stood,
    );
  });

  it("sends only what changed, and nothing when nothing changed", async () => {
    expect(await sendBill(form(), { ...target, edit })).toEqual({
      ok: true,
      data: { id: ID },
    });
    noCall();
    await sendBill(form({ internalNotes: "seen" }), { ...target, edit });
    expect(h.updateBill.mock.calls).toEqual([
      [{ internalNotes: "seen", id: ID, version: "1" }],
    ]);
  });

  it("edits a supplier credit with its own call", async () => {
    await sendBill(form({ internalNotes: "seen" }), {
      ...target,
      edit: { ...edit, kind: "supplier_credit" },
    });
    expect(h.updateSupplierCredit).toHaveBeenCalledTimes(1);
    expect(h.updateBill).not.toHaveBeenCalled();
  });

  it("shows an expense the user has already, unless saved as new (B21)", async () => {
    const view = { kind: "same", intro: "introSame", items: [], more: 0 };
    h.checkBillMatch.mockResolvedValue({ ok: true, data: { match: view } });
    expect(await sendBill(form(), target)).toEqual({
      ok: false,
      key: "alreadyRecorded",
      match: view,
    });
    expect(h.createBill).not.toHaveBeenCalled();
    await sendBill(form(), { ...target, separate: true });
    expect(h.createBill).toHaveBeenCalledTimes(1);
  });
});

describe("numbers of the stored tax rows", () => {
  const row = {
    taxType: "fee" as const,
    categoryCode: null,
    rate: null,
    amount: "-2.50",
    baseAmount: "-100.00",
  };
  const vat = { categoryCode: "S", rate: "24.0000" };
  const [line] = form().lines;
  const withRows = (over: {
    storedVat?: object;
    other?: object;
    document?: object;
  }) =>
    form({
      documentTaxes: [{ ...row, ...over.document }],
      lines: [
        {
          ...line,
          storedVat: { ...vat, ...over.storedVat },
          otherTaxes: [{ ...row, ...over.other }],
        },
      ],
    });

  it("takes ordinary stored rows, negative ones too", () => {
    expect(billFormSchema.safeParse(withRows({})).success).toBe(true);
  });

  const huge = "1e400000000";
  it.each([
    ["the stored VAT rate", { storedVat: { rate: huge } }],
    ["another tax's rate", { other: { rate: huge } }],
    ["another tax's amount", { other: { amount: huge } }],
    ["another tax's base", { other: { baseAmount: huge } }],
    ["a document tax's amount", { document: { amount: huge } }],
    ["a document tax's base", { document: { baseAmount: huge } }],
    ["an amount with three decimals", { document: { amount: "1.005" } }],
    ["a long code", { other: { categoryCode: "ABCDEFGHIJK" } }],
  ])("refuses %s, new and edited", async (_name, over) => {
    const bad = withRows(over);
    expect(await sendBill(bad, target)).toMatchObject({ ok: false });
    expect(await sendBill(bad, { ...target, edit })).toMatchObject({
      ok: false,
    });
    expect(
      await sendBill(form(), { ...target, edit: { ...edit, opened: bad } }),
    ).toMatchObject({ ok: false });
    noCall();
  });

  it("refuses more rows than a line holds", () => {
    const many = Array.from({ length: 6 }, () => row);
    expect(
      billFormSchema.safeParse(form({ documentTaxes: many })).success,
    ).toBe(false);
    const lines = [{ ...line, otherTaxes: many }];
    expect(billFormSchema.safeParse(form({ lines })).success).toBe(false);
  });
});

describe("a typed supplier credit the user has already", () => {
  const typed = () => form({ amountsMode: undefined });
  const credit = { ...target, credit: {} };
  const view = { kind: "same" };

  beforeEach(() => {
    h.checkBillMatch.mockResolvedValue({ ok: true, data: { match: view } });
  });

  it("is answered with the panel and books nothing", async () => {
    expect(await sendBill(typed(), credit)).toEqual({
      ok: false,
      key: "alreadyRecorded",
      match: view,
    });
    expect(h.checkBillMatch.mock.calls[0][0]).toMatchObject({
      kind: "supplier_credit",
    });
    expect(h.createSupplierCredit).not.toHaveBeenCalled();
  });

  it("is saved when the user says it is another one", async () => {
    const made = await sendBill(typed(), { ...credit, separate: true });
    expect(made).toEqual({ ok: true, data: { id: ID } });
    expect(h.createSupplierCredit).toHaveBeenCalledTimes(1);
  });
});

describe("booking a file waiting in the inbox", () => {
  const inbox = { ...target, inboxId: INBOX };

  it("sends the bill for the item, new only when told", async () => {
    await sendBill(form(), inbox);
    expect(h.createBillFromInbox).toHaveBeenCalledWith({
      inboxItemId: INBOX,
      bill: expect.objectContaining({ counterpartyName: "Acme" }),
      isNew: false,
    });
  });

  it("sends a credit without the file, payment or mode, lowering the bill", async () => {
    await sendBill(form({ fileId: ID, paidOn: "2026-12-14" }), {
      ...inbox,
      credit: { billId: "bill-1" },
    });
    const [[sent]] = h.createBillFromInbox.mock.calls;
    expect(sent.supplierCredit.credits).toEqual([{ documentId: "bill-1" }]);
    expect(sent.supplierCredit).not.toHaveProperty("fileId");
    expect(sent.supplierCredit).not.toHaveProperty("paidOn");
    expect(sent.supplierCredit).not.toHaveProperty("amountsMode");
    expect(sent).not.toHaveProperty("bill");
  });

  it("answers a booking with the id of the new document", async () => {
    h.createBillFromInbox.mockResolvedValue({
      ok: true,
      data: { kind: "saved", id: "b1" },
    });
    expect(await sendBill(form(), inbox)).toEqual({
      ok: true,
      data: { id: "b1" },
    });
  });

  it("names the bill that already has the purchase", async () => {
    const bill = {
      number: "B 7",
      date: "2026-12-14",
      total: "124.00",
      currency: "EUR",
    };
    h.createBillFromInbox.mockResolvedValue({
      ok: true,
      data: { kind: "booked", id: "b9", own: false, bill },
    });
    expect(await sendBill(form(), inbox)).toEqual({
      ok: false,
      key: "inboxBooked",
      documentId: "b9",
      booked: { ...bill, own: false },
    });
  });

  it.each([
    ["busy", "inboxBusy"],
    ["changed", "changedElsewhere"],
    ["file_gone", "inboxFileGone"],
    ["credit_note", "inboxCreditNote"],
    ["not_found", "inboxGone"],
    ["refused", "refused"],
  ])("answers %s with %s", async (kind, key) => {
    h.createBillFromInbox.mockResolvedValue({ ok: true, data: { kind } });
    expect(await sendBill(form(), inbox)).toEqual({ ok: false, key });
  });
});
