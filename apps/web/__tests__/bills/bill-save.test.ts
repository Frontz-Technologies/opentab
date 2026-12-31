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

const { findMatch, readBill, sendBill } =
  await import("@/app/(app)/expenses/new/bill-save");
const { inboxErrorKey, inboxRefusalKey } =
  await import("@/app/(app)/expenses/inbox-answer");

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
const target = { baseCurrency: "EUR" };
const edit = { id: ID, kind: "bill" as const, version: "1", opened: form() };

/** Read, then send, as the form hook does; a stop is answered without a call. */
const save = async (
  values: BillFormValues,
  to: Parameters<typeof sendBill>[1],
  isNew = false,
) => {
  const read = readBill(values, to);
  return "stop" in read
    ? { ok: false, ...read.stop }
    : sendBill(read, to, isNew);
};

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
    expect(await save(wrong, target)).toEqual(answer);
    expect(await save(wrong, { ...target, edit })).toEqual(answer);
    noCall();
  });

  it("creates with a fitting total and passes on that an earlier save stands", async () => {
    const stood = { ok: true, data: { id: ID, replayed: true } };
    h.createBill.mockResolvedValue(stood);
    expect(await save(form({ totalAsPrinted: "124.00" }), target)).toEqual(
      stood,
    );
  });

  it("sends only what changed, and nothing when nothing changed", async () => {
    expect(await save(form(), { ...target, edit })).toEqual({
      ok: true,
      data: { id: ID },
    });
    noCall();
    await save(form({ internalNotes: "seen" }), { ...target, edit });
    expect(h.updateBill.mock.calls).toEqual([
      [{ internalNotes: "seen", id: ID, version: "1" }],
    ]);
  });

  it("edits a supplier credit with its own call", async () => {
    await save(form({ internalNotes: "seen" }), {
      ...target,
      edit: { ...edit, kind: "supplier_credit" },
    });
    expect(h.updateSupplierCredit).toHaveBeenCalledTimes(1);
    expect(h.updateBill).not.toHaveBeenCalled();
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
    expect(await save(bad, target)).toMatchObject({ ok: false });
    expect(await save(bad, { ...target, edit })).toMatchObject({
      ok: false,
    });
    expect(
      await save(form(), { ...target, edit: { ...edit, opened: bad } }),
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

describe("the check for one the user has already (B21)", () => {
  const view = { kind: "same", intro: "introSame", items: [], more: 0 };

  it.each(["bill", "supplier_credit"] as const)(
    "asks for a %s and answers the match",
    async (kind) => {
      h.checkBillMatch.mockResolvedValue({ ok: true, data: { match: view } });
      expect(await findMatch(form(), kind)).toEqual({
        ok: true,
        data: { match: view },
      });
      expect(h.checkBillMatch.mock.calls[0][0]).toMatchObject({
        kind,
        supplierName: "Acme",
        lines: [{ quantity: "1", unitPrice: "100", taxRate: "24" }],
      });
    },
  );

  it("answers a refused check as it is: nothing is known about a match", async () => {
    const refused = { ok: false, error: { code: "internal", message: "" } };
    h.checkBillMatch.mockResolvedValue(refused);
    expect(await findMatch(form(), "bill")).toEqual(refused);
  });
});

describe("booking a file waiting in the inbox", () => {
  const inbox = { ...target, inboxId: INBOX };

  it("sends the bill for the item, new only when told", async () => {
    await save(form(), inbox);
    expect(h.createBillFromInbox).toHaveBeenCalledWith({
      inboxItemId: INBOX,
      bill: expect.objectContaining({ counterpartyName: "Acme" }),
      isNew: false,
    });
    await save(form(), inbox, true);
    expect(h.createBillFromInbox.mock.lastCall?.[0].isNew).toBe(true);
  });

  it("sends a credit without the file, payment or mode, lowering the bill", async () => {
    await save(form({ fileId: ID, paidOn: "2026-12-14" }), {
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

  it.each([
    ["busy", "inboxBusy"],
    ["changed", "changedElsewhere"],
  ])("words %s as %s", (kind, key) => {
    expect(inboxRefusalKey(kind)).toBe(key);
  });

  it.each([
    ["not_found", undefined, "inboxGone"],
    ["invalid_state", "file_gone", "inboxFileGone"],
    ["invalid_state", "credit_note", "inboxCreditNote"],
    ["invalid_state", "currency", null],
  ])("words a refusal %s %s", (code, reason, key) => {
    const issues = reason ? [{ path: "reason", message: reason }] : [];
    expect(inboxErrorKey({ code, message: "", issues } as never)).toBe(key);
  });
});
