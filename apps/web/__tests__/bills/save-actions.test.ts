import { beforeEach, describe, expect, it, vi } from "vitest";
import { billFormSchema, type BillFormValues } from "@/lib/entities";

const h = vi.hoisted(() => ({
  session: { org: { defaultCurrency: "EUR" } } as unknown,
  execute: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  authorizeSession: async () => h.session,
}));
const match = vi.hoisted(() => ({ find: vi.fn() }));
vi.mock("@/app/(app)/expenses/bill-match", () => ({
  findBillMatch: match.find,
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({ ctx: true }),
  execute: h.execute,
}));

const { createBillAction, createSupplierCreditAction, updateBillAction } =
  await import("@/app/(app)/expenses/bill-actions");

const ID = "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11";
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
const edit = { id: ID, kind: "bill", version: "1", opened: form() };

beforeEach(() => {
  h.session = { org: { defaultCurrency: "EUR" } };
  h.execute.mockReset();
  match.find.mockReset();
  match.find.mockResolvedValue(null);
  h.execute.mockResolvedValue({ ok: true, data: { id: ID } });
});

describe("saving an expense", () => {
  it("refuses a printed total the lines do not add up to, new and edited", async () => {
    const wrong = form({ totalAsPrinted: "130.00" });
    const answer = { ok: false, key: "statedTotal", field: "totalAsPrinted" };
    expect(await createBillAction(wrong)).toEqual(answer);
    expect(await updateBillAction(wrong, edit)).toEqual(answer);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("creates with a fitting total and says when an earlier save stands", async () => {
    h.execute.mockResolvedValue({
      ok: true,
      data: { id: ID, replayed: true },
    });
    expect(await createBillAction(form({ totalAsPrinted: "124.00" }))).toEqual({
      ok: true,
      id: ID,
      firstContentKept: true,
    });
    expect(h.execute.mock.calls[0][0]).toBe("create_bill");
  });

  it("sends only what changed, and nothing when nothing changed", async () => {
    expect(await updateBillAction(form(), edit)).toEqual({ ok: true, id: ID });
    expect(h.execute).not.toHaveBeenCalled();
    await updateBillAction(form({ internalNotes: "seen" }), edit);
    expect(h.execute.mock.calls[0].slice(0, 2)).toEqual([
      "update_bill",
      { internalNotes: "seen", id: ID, version: "1" },
    ]);
  });

  it("shows an expense the user has already, unless saved as new (B21)", async () => {
    const view = { kind: "same", intro: "x", items: [], more: 0 };
    match.find.mockResolvedValue(view);
    expect(await createBillAction(form())).toMatchObject({
      ok: false,
      match: view,
    });
    expect(h.execute).not.toHaveBeenCalled();
    expect((await createBillAction(form(), { separate: true })).ok).toBe(true);
  });

  it("books no 0.00 expense from a receipt", async () => {
    const free = form({
      amountsMode: undefined,
      fileId: ID,
      lines: [
        {
          name: "Goods",
          quantity: "1",
          unitPrice: "0",
          taxCategory: "standard",
          taxRate: "24",
        },
      ],
    });
    expect(await createBillAction(free)).toEqual({
      ok: false,
      key: "zeroTotal",
    });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("refuses a role that may not write", async () => {
    h.session = null;
    expect(await createBillAction(form())).toMatchObject({
      key: "noPermission",
    });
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
  ])("refuses %s in both save actions", async (_name, over) => {
    const bad = withRows(over);
    expect(await createBillAction(bad)).toMatchObject({ ok: false });
    expect(await updateBillAction(bad, edit)).toMatchObject({ ok: false });
    expect(
      await updateBillAction(form(), { ...edit, opened: bad }),
    ).toMatchObject({ ok: false });
    expect(h.execute).not.toHaveBeenCalled();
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
  const credit = () =>
    form({ amountsMode: undefined, attemptId: form().attemptId });

  it("is answered with the panel and books nothing", async () => {
    match.find.mockResolvedValue({ kind: "same" });
    expect(await createSupplierCreditAction(credit(), null)).toEqual({
      ok: false,
      key: "alreadyRecorded",
      match: { kind: "same" },
    });
    expect(match.find.mock.calls[0][1]).toMatchObject({
      kind: "supplier_credit",
    });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("is saved when the user says it is another one", async () => {
    match.find.mockResolvedValue({ kind: "same" });
    const made = await createSupplierCreditAction(credit(), null, {
      separate: true,
    });
    expect(made).toEqual({ ok: true, id: ID });
    expect(h.execute.mock.calls[0][0]).toBe("create_supplier_credit");
  });
});
