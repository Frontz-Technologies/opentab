import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: {} as unknown,
  execute: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  authorizeSession: async () => h.session,
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({ ctx: true }),
  execute: h.execute,
}));

const bill = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/app/(app)/expenses/[id]/bill-load", () => ({
  loadBill: async () => bill.current,
}));

const { saveSupplierContact } =
  await import("@/app/(app)/expenses/bill-supplier-actions");
const { deleteExpenseDocument, recordBillPayment, voidBillPayment } =
  await import("@/app/(app)/expenses/bill-actions");

const ID = "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11";
const PAYMENT = "0b9e0c57-52c4-4a55-9a5a-0f2f4b6d1c22";

beforeEach(() => {
  h.session = {};
  h.execute.mockReset();
  h.execute.mockResolvedValue({ ok: true, data: {} });
});

describe("the buttons of the expense page", () => {
  it("records a payment on the bill with the attempt key", async () => {
    const input = { id: ID, paidOn: "2026-12-20", amount: "50.00" };
    await recordBillPayment({ ...input, attemptKey: "k-1" });
    expect(h.execute).toHaveBeenCalledWith("record_payment_bill", input, {
      ctx: true,
      idempotencyKey: "k-1",
    });
  });

  it("cancels a payment", async () => {
    await voidBillPayment({ id: PAYMENT, documentId: ID });
    expect(h.execute.mock.calls[0].slice(0, 2)).toEqual([
      "void_payment",
      { id: PAYMENT },
    ]);
  });

  it("deleting voids the bill with its payment, or the supplier credit", async () => {
    await deleteExpenseDocument({ id: ID, kind: "bill", withPayment: true });
    await deleteExpenseDocument({
      id: ID,
      kind: "supplier_credit",
      withPayment: false,
    });
    expect(h.execute.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      ["void_bill", { id: ID, withPayment: true }],
      ["void_supplier_credit", { id: ID }],
    ]);
  });

  it("says in words what must go first", async () => {
    h.execute.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_state",
        nextActions: ["void_supplier_credit"],
      },
    });
    expect(
      await deleteExpenseDocument({ id: ID, kind: "bill", withPayment: false }),
    ).toEqual({ ok: false, key: "voidSupplierCreditFirst" });
  });

  it("does nothing for a role that may not write", async () => {
    h.session = null;
    expect(
      await voidBillPayment({ id: PAYMENT, documentId: ID }),
    ).toMatchObject({ key: "noPermission" });
    expect(h.execute).not.toHaveBeenCalled();
  });
});

describe("keeping the named supplier as a contact", () => {
  const named = {
    id: ID,
    kind: "bill",
    contactId: null,
    counterpartyName: "Acme",
    counterpartyTaxId: "123",
  };

  it("makes the contact from the stored name and puts the expense on it", async () => {
    bill.current = named;
    h.execute.mockResolvedValueOnce({ ok: true, data: { id: PAYMENT } });
    expect(await saveSupplierContact({ documentId: ID })).toEqual({ ok: true });
    expect(h.execute.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      [
        "create_contact",
        {
          type: "supplier",
          classification: "business",
          company: "Acme",
          vatNumber: "123",
        },
      ],
      ["update_bill", { id: ID, contactId: PAYMENT }],
    ]);
  });

  it("makes no second contact for an expense that has one", async () => {
    bill.current = { ...named, contactId: PAYMENT };
    expect(await saveSupplierContact({ documentId: ID })).toMatchObject({
      ok: false,
    });
    expect(h.execute).not.toHaveBeenCalled();
  });
});
